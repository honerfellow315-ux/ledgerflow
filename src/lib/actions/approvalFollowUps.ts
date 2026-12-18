/**
 * Approval Follow-ups server functions (chasing clients about their invoices, one invoice at a time).
 *  - Seeing the list needs Follow-ups (view) and Invoices (view), because it shows invoice amounts.
 *  - Logging a chase needs Follow-ups (create).
 * Nothing is emailed. The figures are worked out on the server (src/lib/server/approvalFollowUps.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../server/db";
import { requirePermission } from "../server/auth";
import { recordActivity } from "../server/activity";
import { uid } from "../server/id";
import { round2 } from "../ledger/calc";
import { isRealDay } from "../tasks/rules";
import { loadApprovals } from "../server/approvalFollowUps";
import { assertScopeAllows, getBillingScope } from "../server/companyScope";
import { loadBillingOptions } from "../server/companyStats";
import type { StatsClientOption, StatsCompanyOption } from "../companyStats/data";
import { METHODS, type Contact } from "../followUps/data";
import {
  WAIT_BUCKETS,
  type ApprovalRow,
  type InvoiceApprovalFollowUp,
} from "../approvalFollowUps/data";

async function requireAccess() {
  await requirePermission("invoices", "view");
  return requirePermission("followUps", "view");
}

const URGENCY = { overdue: 0, today: 1, none: 2, later: 3 } as const;

export type ApprovalFilter = "all" | "due" | "promised" | "never";
export type ApprovalStatusFilter = "all" | "unapproved" | "approved";

export interface ApprovalFollowUpPage {
  today: string;
  rows: ApprovalRow[];
  total: number;
  page: number;
  pageSize: number;
  /** Companies and clients this user may pick in the filters. */
  options: { companies: StatsCompanyOption[]; clients: StatsClientOption[] };
  /**
   * Every figure here follows the Company, Client and date filters. The due / promised / never
   * counts also follow the status filter (but not the search box).
   */
  summary: {
    approved: { count: number; amount: number };
    unapproved: { count: number; amount: number };
    clients: number;
    due: number;
    promised: number;
    never: number;
    buckets: number[];
  };
}

const optionalDay = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/);

/** The list has one row per invoice, approved or not, so every invoice is chased on its own. */
export const listApprovalFollowUps = createServerFn({ method: "GET" })
  .validator(
    z.object({
      filter: z.enum(["all", "due", "promised", "never"]).default("all"),
      status: z.enum(["all", "unapproved", "approved"]).default("all"),
      companyId: z.string().min(1).nullable().default(null),
      clientId: z.string().min(1).nullable().default(null),
      dateFrom: optionalDay.default(""),
      dateTo: optionalDay.default(""),
      search: z.string().trim().max(80).default(""),
      page: z.number().int().min(1).max(10000).default(1),
      pageSize: z.number().int().min(5).max(100).default(50),
    }),
  )
  .handler(async ({ data }): Promise<ApprovalFollowUpPage> => {
    await requireAccess();
    const set = await loadApprovals();

    // Only the companies and clients this user may see; the filters narrow it further.
    const scope = await getBillingScope();
    if (data.companyId) assertScopeAllows(scope, data.companyId);
    const opts = await loadBillingOptions(scope);
    const companyOf = new Map(opts.clients.map((c) => [c.id, c.companyId]));
    if (data.clientId && !companyOf.has(data.clientId)) {
      throw new Response("Unknown client", { status: 400 });
    }

    // Company, client and date decide what every card shows (status is applied after this).
    const scoped = set.rows.filter((r) => {
      if (!companyOf.has(r.clientId)) return false;
      if (data.companyId && companyOf.get(r.clientId) !== data.companyId) return false;
      if (data.clientId && r.clientId !== data.clientId) return false;
      if (data.dateFrom && r.invoiceDate < data.dateFrom) return false;
      if (data.dateTo && r.invoiceDate > data.dateTo) return false;
      return true;
    });
    const approvedRows = scoped.filter((r) => r.approved);
    const unapprovedRows = scoped.filter((r) => !r.approved);
    const sumOf = (rows: typeof scoped) => round2(rows.reduce((a, r) => a + r.total, 0));

    const base = scoped.filter((r) => {
      if (data.status === "approved" && !r.approved) return false;
      if (data.status === "unapproved" && r.approved) return false;
      return true;
    });

    const needle = data.search.toLowerCase();
    const filtered = base
      .filter((r) => {
        if (data.filter === "due") return r.state === "overdue" || r.state === "today";
        if (data.filter === "promised") return r.promisedDate !== null;
        if (data.filter === "never") return r.contactCount === 0;
        return true;
      })
      .filter((r) => (needle ? `${r.client} ${r.number}`.toLowerCase().includes(needle) : true))
      .sort(
        (a, b) =>
          URGENCY[a.state] - URGENCY[b.state] ||
          Number(a.approved) - Number(b.approved) ||
          b.daysWaiting - a.daysWaiting ||
          a.client.localeCompare(b.client) ||
          a.number.localeCompare(b.number),
      );

    const start = (data.page - 1) * data.pageSize;
    return {
      today: set.today,
      rows: filtered.slice(start, start + data.pageSize),
      total: filtered.length,
      page: data.page,
      pageSize: data.pageSize,
      options: { companies: opts.billing, clients: opts.clients },
      summary: {
        approved: { count: approvedRows.length, amount: sumOf(approvedRows) },
        unapproved: { count: unapprovedRows.length, amount: sumOf(unapprovedRows) },
        clients: new Set(unapprovedRows.map((r) => r.clientId)).size,
        due: base.filter((r) => r.state === "overdue" || r.state === "today").length,
        promised: base.filter((r) => r.promisedDate !== null).length,
        never: base.filter((r) => r.contactCount === 0).length,
        buckets: WAIT_BUCKETS.map((b) =>
          sumOf(unapprovedRows.filter((r) => r.daysWaiting >= b.min && r.daysWaiting <= b.max)),
        ),
      },
    };
  });

/** One invoice: its details and its contact history (latest 100). */
export const getInvoiceApprovalFollowUp = createServerFn({ method: "POST" })
  .validator(z.object({ invoiceId: z.string().min(1).max(100) }))
  .handler(async ({ data }): Promise<InvoiceApprovalFollowUp> => {
    await requireAccess();
    const found = await db.execute(
      sql`SELECT client_id FROM invoices WHERE id = ${data.invoiceId} AND deleted_at IS NULL LIMIT 1`,
    );
    const clientId = (found.rows[0] as { client_id: string } | undefined)?.client_id;
    if (!clientId) throw new Error("That invoice no longer exists.");
    const set = await loadApprovals(clientId);
    const r = set.rows.find((x) => x.id === data.invoiceId);
    if (!r) throw new Error("That invoice no longer exists.");
    // This invoice's own chases, plus older chases made against the whole client.
    const res = await db.execute(sql`
      SELECT id, at, method, note, by_name, (invoice_id IS NULL) AS earlier
      FROM approval_follow_up_contacts
      WHERE invoice_id = ${data.invoiceId} OR (invoice_id IS NULL AND client_id = ${clientId})
      ORDER BY at DESC LIMIT 100`);
    const contacts: Contact[] = (
      res.rows as {
        id: string;
        at: Date | string;
        method: string;
        note: string;
        by_name: string;
        earlier: boolean;
      }[]
    ).map((c) => ({
      id: c.id,
      at: new Date(c.at).toISOString(),
      method: c.method,
      note: c.note,
      by: c.by_name,
      ...(c.earlier ? { earlier: true } : {}),
    }));
    return {
      id: r.id,
      clientId: r.clientId,
      client: r.client,
      number: r.number,
      invoiceDate: r.invoiceDate,
      approved: r.approved,
      total: round2(r.total),
      outstanding: round2(r.outstanding),
      status: r.status,
      daysWaiting: r.daysWaiting,
      contacts,
      contactCount: r.contactCount,
    };
  });

const day = z.string().refine(isRealDay, "That is not a real date.");

/** Saves one chase of ONE invoice and where that invoice stands now (next chase, promised date). */
export const logApprovalFollowUp = createServerFn({ method: "POST" })
  .validator(
    z.object({
      invoiceId: z.string().min(1).max(100),
      method: z.string().refine((m) => METHODS.includes(m), "Choose how you chased."),
      note: z.string().trim().min(1, "Write what happened.").max(2000),
      /** null = no promise (clears an old one). */
      promisedDate: day.nullable(),
      nextFollowUp: day.nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const actor = await requirePermission("followUps", "create");
    const found = await db.execute(sql`
      SELECT i.number, i.client_id, c.name AS client
      FROM invoices i JOIN clients c ON c.id = i.client_id
      WHERE i.id = ${data.invoiceId} AND i.deleted_at IS NULL AND c.deleted_at IS NULL LIMIT 1`);
    const inv = found.rows[0] as { number: string; client_id: string; client: string } | undefined;
    if (!inv) throw new Error("That invoice no longer exists.");
    const id = uid("afu");
    const who = actor.displayName || actor.username;
    await db.execute(sql`
      INSERT INTO approval_follow_up_contacts (id, client_id, invoice_id, method, note, by_id, by_name)
      VALUES (${id}, ${inv.client_id}, ${data.invoiceId}, ${data.method}, ${data.note}, ${actor.id}, ${who})`);
    await db.execute(sql`
      INSERT INTO approval_follow_up_invoice_state (invoice_id, next_follow_up, promised_date, updated_at)
      VALUES (${data.invoiceId}, ${data.nextFollowUp}, ${data.promisedDate}, now())
      ON CONFLICT (invoice_id) DO UPDATE
        SET next_follow_up = EXCLUDED.next_follow_up, promised_date = EXCLUDED.promised_date, updated_at = now()`);

    // Keep the client-level dates (used by the login pop-ups) in step: the earliest date among the
    // client's invoices that are still unapproved.
    await db.execute(sql`
      INSERT INTO approval_follow_up_state (client_id, next_follow_up, promised_date, updated_at)
      SELECT ${inv.client_id}, min(s.next_follow_up), min(s.promised_date), now()
      FROM approval_follow_up_invoice_state s
      JOIN invoices i ON i.id = s.invoice_id
      WHERE i.client_id = ${inv.client_id} AND i.deleted_at IS NULL AND i.approved = false
      ON CONFLICT (client_id) DO UPDATE
        SET next_follow_up = EXCLUDED.next_follow_up, promised_date = EXCLUDED.promised_date, updated_at = now()`);

    await recordActivity({
      actor,
      action: "created",
      module: "followUps",
      entityId: id,
      label: `Approval follow-up — ${inv.client}, ${inv.number}`,
      details: `${data.method}${data.promisedDate ? `, will approve ${data.promisedDate}` : ""}${data.nextFollowUp ? `, next ${data.nextFollowUp}` : ""}`,
    });
    return { ok: true };
  });
