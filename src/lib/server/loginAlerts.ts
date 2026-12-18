/**
 * Login alerts, server side: gathers what needs attention for ONE user.
 * No HTTP here; src/lib/actions/loginAlerts.ts wraps it (and checks the session first).
 *
 * Rules (the server decides, the browser only decides WHEN to show):
 *  - Everything is filtered by what the user may see, and counted that way too, because a
 *    total would leak what the user is not allowed to open.
 *  - Billing scope (Contract A) is applied through clients.company_id.
 *  - Overdue amounts use the same maths as the Follow-ups screen: buildInvoiceViews, then
 *    applyClientCredit (carried-forward overpayments); paid invoices are never overdue.
 *  - Invoices are grouped per client (one item per client). Tasks are one item per task.
 *  - Only the 30 most urgent items are sent, but `total` and `counts` cover everything.
 */
import { and, asc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { db } from "./db";
import { clients, creditNotes, invoices, payments, tasks } from "../../../drizzle/schema";
import { stripNullsAll } from "./normalize";
import {
  applyClientCredit,
  buildInvoiceViews,
  formatDate,
  formatMoney,
  round2,
} from "../ledger/calc";
import type { Client, CreditNote, Invoice, Payment } from "../ledger/types";
import { hasPermission } from "../permissions";
import { londonToday } from "./followUps";
import { billingScopeFor, scopeSql, type CompanyScope } from "./companyScope";
import type { UserRow } from "./auth";
import type { AlertItem, AlertKind, AlertSummary } from "../alerts/data";
import { KIND_SEVERITY, MAX_ITEMS, emptyCounts, pickMostUrgent } from "../alerts/queue";

/** The database handle (a parameter so scripts can run these queries on a test database). */
export type AlertDb = typeof db;

export type AlertCore = Omit<AlertSummary, "sessionKey">;

type Lists = Partial<Record<AlertKind, AlertItem[]>>;
type Counts = Record<AlertKind, number>;

interface Part {
  lists: Lists;
  counts: Partial<Counts>;
}

const OPEN_STATUSES = ["todo", "in_progress"];
/** An invoice with less than this left to pay counts as paid (same threshold as calc.ts). */
const PENNY = 0.004;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** Whole days from `from` to `to` (both yyyy-mm-dd), never negative. */
function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

function shorten(text: string, max = 70): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1).trimEnd()}…` : t;
}

function item(
  kind: AlertKind,
  key: string,
  title: string,
  detail: string,
  href: string,
): AlertItem {
  return { key, kind, severity: KIND_SEVERITY[kind], title, detail, href };
}

/* ------------------------------------------------------------------ *
 * Invoices: overdue, due today and (from the same load) follow-ups due
 * ------------------------------------------------------------------ */

interface LateClient {
  id: string;
  name: string;
  amount: number;
  count: number;
  /** Days late (overdue) of the oldest invoice. */
  oldest: number;
}

async function loadInvoiceParts(
  database: AlertDb,
  scope: CompanyScope,
  today: string,
  want: { overdue: boolean; dueToday: boolean; followUps: boolean },
  hrefs: { overdue: string },
): Promise<Part> {
  const empty: Part = { lists: {}, counts: {} };
  // Clients (inside the billing scope) with at least one invoice due today or earlier. Their
  // WHOLE account is loaded below so payments, credit notes and carried-forward credit are exact.
  const scoped = scopeSql(scope, sql`c.company_id`);
  const owing = sql`SELECT DISTINCT i.client_id FROM invoices i JOIN clients c ON c.id = i.client_id
    WHERE i.deleted_at IS NULL AND c.deleted_at IS NULL AND i.due_date <= ${today}${
      scoped ? sql` AND ${scoped}` : sql``
    }`;

  const invRows = stripNullsAll(
    await database
      .select()
      .from(invoices)
      .where(and(isNull(invoices.deletedAt), sql`${invoices.clientId} IN (${owing})`)),
  ) as unknown as Invoice[];
  if (invRows.length === 0) return empty;
  const [payRows, cnRows, clientRows, stateRes] = await Promise.all([
    database
      .select()
      .from(payments)
      .where(and(isNull(payments.deletedAt), sql`${payments.clientId} IN (${owing})`))
      .then((r) => stripNullsAll(r) as unknown as Payment[]),
    database
      .select()
      .from(creditNotes)
      .where(and(isNull(creditNotes.deletedAt), sql`${creditNotes.clientId} IN (${owing})`))
      .then((r) => stripNullsAll(r) as unknown as CreditNote[]),
    database
      .select()
      .from(clients)
      .where(and(isNull(clients.deletedAt), sql`${clients.id} IN (${owing})`))
      .then((r) => stripNullsAll(r) as unknown as Client[]),
    want.followUps
      ? database.execute(sql`
          SELECT client_id, next_follow_up FROM follow_up_state
          WHERE next_follow_up IS NOT NULL AND next_follow_up <= ${today}
            AND client_id IN (${owing})`)
      : Promise.resolve({ rows: [] as unknown[] }),
  ]);

  const views = buildInvoiceViews(invRows, payRows, clientRows, cnRows);
  const byClient = new Map<string, typeof views>();
  for (const v of views) byClient.set(v.clientId, [...(byClient.get(v.clientId) ?? []), v]);

  const overdue: LateClient[] = [];
  const dueToday: LateClient[] = [];
  for (const c of clientRows) {
    const { views: withCredit } = applyClientCredit(byClient.get(c.id) ?? []);
    const open = withCredit.filter((v) => v.effectiveOutstanding > PENNY);
    const late = open.filter((v) => v.dueDate < today);
    const due = open.filter((v) => v.dueDate === today);
    if (late.length > 0)
      overdue.push({
        id: c.id,
        name: c.name,
        amount: round2(late.reduce((a, v) => a + v.effectiveOutstanding, 0)),
        count: late.length,
        oldest: Math.max(...late.map((v) => daysBetween(v.dueDate, today))),
      });
    if (due.length > 0)
      dueToday.push({
        id: c.id,
        name: c.name,
        amount: round2(due.reduce((a, v) => a + v.effectiveOutstanding, 0)),
        count: due.length,
        oldest: 0,
      });
  }
  const byAmount = (a: LateClient, b: LateClient) =>
    b.amount - a.amount || a.name.localeCompare(b.name);
  overdue.sort(byAmount);
  dueToday.sort(byAmount);

  const part: Part = { lists: {}, counts: {} };
  if (want.overdue) {
    part.counts.invoice_overdue = overdue.length;
    part.lists.invoice_overdue = overdue
      .slice(0, MAX_ITEMS)
      .map((c) =>
        item(
          "invoice_overdue",
          `invoice_overdue:${c.id}`,
          `${c.name}: ${plural(c.count, "overdue invoice")}`,
          `${formatMoney(c.amount)} overdue, oldest ${plural(c.oldest, "day")}`,
          hrefs.overdue,
        ),
      );
  }
  if (want.dueToday) {
    part.counts.invoice_due_today = dueToday.length;
    part.lists.invoice_due_today = dueToday
      .slice(0, MAX_ITEMS)
      .map((c) =>
        item(
          "invoice_due_today",
          `invoice_due_today:${c.id}`,
          `${c.name}: ${plural(c.count, "invoice")} due today`,
          `${formatMoney(c.amount)} falls due today`,
          "/invoices",
        ),
      );
  }
  if (want.followUps) {
    // Same as the Follow-ups screen: only clients that still have something overdue, whose
    // next chase is today or earlier.
    const next = new Map(
      (stateRes.rows as { client_id: string; next_follow_up: string }[]).map((r) => [
        r.client_id,
        r.next_follow_up,
      ]),
    );
    const due = overdue
      .filter((c) => next.has(c.id))
      .map((c) => ({ ...c, next: next.get(c.id)! }))
      .sort(
        (a, b) =>
          a.next.localeCompare(b.next) || b.amount - a.amount || a.name.localeCompare(b.name),
      );
    part.counts.follow_up_due = due.length;
    part.lists.follow_up_due = due
      .slice(0, MAX_ITEMS)
      .map((c) =>
        item(
          "follow_up_due",
          `follow_up_due:${c.id}:${c.next}`,
          `${c.name}: follow-up due`,
          `${c.next < today ? `Chase was due ${formatDate(c.next)}` : "Chase due today"}, ${formatMoney(c.amount)} overdue`,
          "/follow-ups",
        ),
      );
  }
  return part;
}

/* ------------------------------------------------------------------ *
 * Unapproved invoices (and their follow-ups)
 * ------------------------------------------------------------------ */

/** Exact invoice totals (inc VAT, like the Approval Follow-ups screen) for these clients. */
async function unapprovedTotals(database: AlertDb, ids: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (ids.length === 0) return out;
  const invRows = stripNullsAll(
    await database
      .select()
      .from(invoices)
      .where(
        and(
          isNull(invoices.deletedAt),
          eq(invoices.approved, false),
          inArray(invoices.clientId, ids),
        ),
      ),
  ) as unknown as Invoice[];
  const payRows = stripNullsAll(
    await database
      .select()
      .from(payments)
      .where(and(isNull(payments.deletedAt), inArray(payments.clientId, ids))),
  ) as unknown as Payment[];
  const clientRows = stripNullsAll(
    await database
      .select()
      .from(clients)
      .where(and(isNull(clients.deletedAt), inArray(clients.id, ids))),
  ) as unknown as Client[];
  for (const v of buildInvoiceViews(invRows, payRows, clientRows, [])) {
    out.set(v.clientId, round2((out.get(v.clientId) ?? 0) + v.total));
  }
  return out;
}

interface UnapprovedRow {
  client_id: string;
  name: string;
  n: number;
  oldest: string;
  next_follow_up?: string;
  total_clients: number;
}

async function loadUnapprovedParts(
  database: AlertDb,
  scope: CompanyScope,
  today: string,
  want: { unapproved: boolean; followUps: boolean },
): Promise<Part> {
  const part: Part = { lists: {}, counts: {} };
  const scoped = scopeSql(scope, sql`c.company_id`);
  const scopeClause = scoped ? sql` AND ${scoped}` : sql``;

  const [plain, chased] = await Promise.all([
    want.unapproved
      ? database.execute(sql`
          SELECT i.client_id, c.name, count(*)::int AS n, min(i.invoice_date) AS oldest,
                 count(*) OVER ()::int AS total_clients
          FROM invoices i JOIN clients c ON c.id = i.client_id
          WHERE i.deleted_at IS NULL AND c.deleted_at IS NULL AND i.approved = false${scopeClause}
          GROUP BY i.client_id, c.name
          ORDER BY min(i.invoice_date) ASC, c.name ASC
          LIMIT ${MAX_ITEMS}`)
      : Promise.resolve({ rows: [] as unknown[] }),
    want.followUps
      ? database.execute(sql`
          SELECT s.client_id, c.name, s.next_follow_up, count(*)::int AS n,
                 min(i.invoice_date) AS oldest, count(*) OVER ()::int AS total_clients
          FROM approval_follow_up_state s
          JOIN clients c ON c.id = s.client_id
          JOIN invoices i ON i.client_id = c.id AND i.deleted_at IS NULL AND i.approved = false
          WHERE s.next_follow_up IS NOT NULL AND s.next_follow_up <= ${today}
            AND c.deleted_at IS NULL${scopeClause}
          GROUP BY s.client_id, c.name, s.next_follow_up
          ORDER BY s.next_follow_up ASC, min(i.invoice_date) ASC, c.name ASC
          LIMIT ${MAX_ITEMS}`)
      : Promise.resolve({ rows: [] as unknown[] }),
  ]);
  const plainRows = plain.rows as UnapprovedRow[];
  const chasedRows = chased.rows as UnapprovedRow[];

  const totals = await unapprovedTotals(database, [
    ...new Set([...plainRows, ...chasedRows].map((r) => r.client_id)),
  ]);
  const waiting = (r: UnapprovedRow) => plural(daysBetween(r.oldest, today), "day");

  if (want.unapproved) {
    part.counts.invoice_unapproved = plainRows[0]?.total_clients ?? 0;
    part.lists.invoice_unapproved = plainRows.map((r) =>
      item(
        "invoice_unapproved",
        `invoice_unapproved:${r.client_id}`,
        `${r.name}: ${plural(r.n, "unapproved invoice")}`,
        `${formatMoney(totals.get(r.client_id) ?? 0)} waiting for approval, oldest ${waiting(r)}`,
        "/invoices",
      ),
    );
  }
  if (want.followUps) {
    part.counts.approval_follow_up_due = chasedRows[0]?.total_clients ?? 0;
    part.lists.approval_follow_up_due = chasedRows.map((r) => {
      const next = r.next_follow_up ?? today;
      return item(
        "approval_follow_up_due",
        `approval_follow_up_due:${r.client_id}:${next}`,
        `${r.name}: approval chase due`,
        `${next < today ? `Chase was due ${formatDate(next)}` : "Chase due today"}, ${plural(r.n, "invoice")} (${formatMoney(totals.get(r.client_id) ?? 0)}) unapproved`,
        "/approval-follow-ups",
      );
    });
  }
  return part;
}

/* ------------------------------------------------------------------ *
 * Tasks
 * ------------------------------------------------------------------ */

async function loadTaskParts(
  database: AlertDb,
  user: Pick<UserRow, "id" | "role">,
  today: string,
): Promise<Part> {
  const isAdmin = user.role === "admin";
  // Admin: every user's tasks. Everyone else: only the tasks assigned to themselves.
  const mine = isAdmin ? sql`` : sql`WHERE assignee_id = ${user.id}`;
  const countRes = await database.execute(sql`
    SELECT count(*) FILTER (WHERE status IN ('todo', 'in_progress') AND date < ${today})::int AS overdue,
           count(*) FILTER (WHERE status IN ('todo', 'in_progress') AND date = ${today})::int AS due_today,
           count(*) FILTER (WHERE status = 'completed')::int AS to_verify
    FROM tasks ${mine}`);
  const c = (countRes.rows[0] ?? {}) as {
    overdue?: number;
    due_today?: number;
    to_verify?: number;
  };
  const overdueN = Number(c.overdue ?? 0);
  const dueN = Number(c.due_today ?? 0);
  const verifyN = isAdmin ? Number(c.to_verify ?? 0) : 0;

  const owner = isAdmin ? undefined : eq(tasks.assigneeId, user.id);
  const rows = (cond: ReturnType<typeof and>) =>
    database
      .select({
        id: tasks.id,
        text: tasks.text,
        assigneeName: tasks.assigneeName,
        date: tasks.date,
      })
      .from(tasks)
      .where(and(owner, cond))
      .orderBy(asc(tasks.date), asc(tasks.createdAt), asc(tasks.id))
      .limit(MAX_ITEMS);
  const [overdueRows, dueRows, verifyRows] = await Promise.all([
    overdueN > 0 ? rows(and(inArray(tasks.status, OPEN_STATUSES), lt(tasks.date, today))) : [],
    dueN > 0 ? rows(and(inArray(tasks.status, OPEN_STATUSES), eq(tasks.date, today))) : [],
    verifyN > 0 ? rows(eq(tasks.status, "completed")) : [],
  ]);
  const who = (name: string) => (isAdmin ? ` · ${name.trim() || "Unassigned"}` : "");

  return {
    counts: { task_overdue: overdueN, task_due_today: dueN, task_to_verify: verifyN },
    lists: {
      task_overdue: overdueRows.map((t) =>
        item(
          "task_overdue",
          `task_overdue:${t.id}`,
          `Overdue task: ${shorten(t.text)}`,
          `${plural(daysBetween(t.date, today), "day")} late, was due ${formatDate(t.date)}${who(t.assigneeName)}`,
          "/tasks",
        ),
      ),
      task_due_today: dueRows.map((t) =>
        item(
          "task_due_today",
          `task_due_today:${t.id}`,
          `Task due today: ${shorten(t.text)}`,
          `Due today${who(t.assigneeName)}`,
          "/tasks",
        ),
      ),
      task_to_verify: verifyRows.map((t) =>
        item(
          "task_to_verify",
          `task_to_verify:${t.id}`,
          `Task to verify: ${shorten(t.text)}`,
          `Marked done${t.assigneeName.trim() ? ` by ${t.assigneeName.trim()}` : ""}, waiting for your check`,
          "/tasks",
        ),
      ),
    },
  };
}

/* ------------------------------------------------------------------ *
 * Put it together
 * ------------------------------------------------------------------ */

/** Everything this user may see, worked out fresh (no cache). */
export async function loadAlertsFor(
  database: AlertDb,
  user: Pick<UserRow, "id" | "role" | "permissions">,
  scope: CompanyScope,
  today: string = londonToday(),
): Promise<AlertCore> {
  const can = (m: Parameters<typeof hasPermission>[2], a: Parameters<typeof hasPermission>[3]) =>
    hasPermission(user.role, user.permissions, m, a);
  const isAdmin = user.role === "admin";

  const canInvoices = can("invoices", "view");
  // The Follow-ups screens also need Invoices (view), because they show invoice amounts, so an
  // alert that links there is only sent to someone who can open them.
  const canFollowUps = can("followUps", "view") && canInvoices;
  const canApprove = can("invoices", "approve") && canInvoices;
  const canTasks = can("tasks", "view");

  const parts = await Promise.all([
    canInvoices || canFollowUps
      ? loadInvoiceParts(
          database,
          scope,
          today,
          { overdue: canInvoices, dueToday: canInvoices, followUps: canFollowUps },
          { overdue: canFollowUps ? "/follow-ups" : "/invoices" },
        )
      : null,
    canApprove || canFollowUps
      ? loadUnapprovedParts(database, scope, today, {
          unapproved: canApprove,
          followUps: canFollowUps,
        })
      : null,
    canTasks ? loadTaskParts(database, { id: user.id, role: user.role }, today) : null,
  ]);

  const counts = emptyCounts();
  const lists: Lists = {};
  for (const p of parts) {
    if (!p) continue;
    for (const [kind, n] of Object.entries(p.counts) as [AlertKind, number][]) {
      counts[kind] += n;
    }
    for (const [kind, list] of Object.entries(p.lists) as [AlertKind, AlertItem[]][]) {
      lists[kind] = [...(lists[kind] ?? []), ...list];
    }
  }
  // Defence in depth: nobody but an admin ever gets the "to verify" kind.
  if (!isAdmin) {
    counts.task_to_verify = 0;
    delete lists.task_to_verify;
  }
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  return { londonToday: today, total, counts, items: pickMostUrgent(lists, MAX_ITEMS) };
}

/* ------------------------------------------------------------------ *
 * Small per-user cache (about 60 s) so several tabs or quick re-checks cannot hammer the
 * database. In memory, per server instance; a failed load is never kept.
 * ------------------------------------------------------------------ */

export const ALERT_CACHE_MS = 60_000;
const CACHE_MAX_USERS = 500;
const cache = new Map<string, { at: number; value: Promise<AlertCore> }>();

export function clearAlertCache(): void {
  cache.clear();
}

export function getAlertsCached(
  user: Pick<UserRow, "id" | "role" | "permissions">,
  now: number = Date.now(),
  load: (u: Pick<UserRow, "id" | "role" | "permissions">) => Promise<AlertCore> = async (u) =>
    loadAlertsFor(db, u, await billingScopeFor(u)),
): Promise<AlertCore> {
  const hit = cache.get(user.id);
  if (hit && now - hit.at < ALERT_CACHE_MS) return hit.value;
  const value = load(user);
  cache.set(user.id, { at: now, value });
  value.catch(() => {
    if (cache.get(user.id)?.value === value) cache.delete(user.id);
  });
  // Keep the map small: drop expired entries, then the oldest ones.
  if (cache.size > CACHE_MAX_USERS) {
    for (const [id, e] of cache) if (now - e.at >= ALERT_CACHE_MS) cache.delete(id);
    while (cache.size > CACHE_MAX_USERS) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
  }
  return value;
}
