/**
 * Approval follow-ups, server side (no auth here; actions/approvalFollowUps.ts wraps it).
 * An invoice counts as unapproved when its `approved` flag is false (the same flag the
 * Invoices screen uses). Totals are worked out with buildInvoiceViews, like everywhere else.
 */
import { isNull } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { db } from "./db";
import { clients, creditNotes, invoices, payments } from "../../../drizzle/schema";
import { stripNullsAll } from "./normalize";
import { buildInvoiceViews, round2 } from "../ledger/calc";
import type { Client, CreditNote, Invoice, Payment } from "../ledger/types";
import { followState } from "../followUps/data";
import { londonToday } from "./followUps";
import {
  WAIT_BUCKETS,
  type ApprovalClient,
  type ClientInvoice,
  type UnapprovedInvoice,
} from "../approvalFollowUps/data";

export interface ApprovalSet {
  today: string;
  approved: { count: number; amount: number };
  unapproved: { count: number; amount: number };
  clients: (ApprovalClient & {
    invoices: UnapprovedInvoice[];
    allInvoices: ClientInvoice[];
  })[];
  /** Unapproved amount by days waiting. */
  buckets: number[];
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

export async function loadApprovals(): Promise<ApprovalSet> {
  const today = londonToday();
  const invRows = stripNullsAll(
    await db.select().from(invoices).where(isNull(invoices.deletedAt)),
  ) as unknown as Invoice[];
  const payRows = stripNullsAll(
    await db.select().from(payments).where(isNull(payments.deletedAt)),
  ) as unknown as Payment[];
  const cnRows = stripNullsAll(
    await db.select().from(creditNotes).where(isNull(creditNotes.deletedAt)),
  ) as unknown as CreditNote[];
  const clientRows = stripNullsAll(
    await db.select().from(clients).where(isNull(clients.deletedAt)),
  ) as unknown as Client[];

  // Invoices of a deleted client are not shown anywhere else, so they are left out here too.
  const live = new Set(clientRows.map((c) => c.id));
  const views = buildInvoiceViews(
    invRows.filter((i) => live.has(i.clientId)),
    payRows,
    clientRows,
    cnRows,
  );
  const approvedViews = views.filter((v) => v.approved);
  const unapprovedViews = views.filter((v) => !v.approved);

  const stateRes = await db.execute(
    sql`SELECT client_id, next_follow_up, promised_date FROM approval_follow_up_state`,
  );
  const stateBy = new Map(
    (
      stateRes.rows as {
        client_id: string;
        next_follow_up: string | null;
        promised_date: string | null;
      }[]
    ).map((r) => [r.client_id, r]),
  );
  const contactRes = await db.execute(sql`
    SELECT DISTINCT ON (client_id) client_id, method, note, at,
           count(*) OVER (PARTITION BY client_id)::int AS n
    FROM approval_follow_up_contacts ORDER BY client_id, at DESC`);
  const contactBy = new Map(
    (
      contactRes.rows as {
        client_id: string;
        method: string;
        note: string;
        at: Date | string;
        n: number;
      }[]
    ).map((r) => [r.client_id, r]),
  );

  const byClient = new Map<string, typeof unapprovedViews>();
  for (const v of unapprovedViews)
    byClient.set(v.clientId, [...(byClient.get(v.clientId) ?? []), v]);

  const viewsByClient = new Map<string, typeof views>();
  for (const v of views)
    viewsByClient.set(v.clientId, [...(viewsByClient.get(v.clientId) ?? []), v]);

  const out: ApprovalSet["clients"] = [];
  for (const c of clientRows) {
    const list = byClient.get(c.id);
    if (!list || list.length === 0) continue;
    const st = stateBy.get(c.id);
    const ct = contactBy.get(c.id);
    const promised = st?.promised_date ?? null;
    const items: UnapprovedInvoice[] = list
      .map((v) => ({
        id: v.id,
        number: v.number,
        invoiceDate: v.invoiceDate,
        total: v.total,
        outstanding: v.outstanding,
        status: v.status,
        daysWaiting: daysBetween(v.invoiceDate, today),
      }))
      .sort((a, b) => b.daysWaiting - a.daysWaiting);
    out.push({
      id: c.id,
      client: c.name,
      amount: round2(items.reduce((a, i) => a + i.total, 0)),
      invoiceCount: items.length,
      oldest: Math.max(...items.map((i) => i.daysWaiting)),
      nextFollowUp: st?.next_follow_up ?? null,
      promisedDate: promised,
      promiseMissed: promised !== null && promised < today,
      state: followState(st?.next_follow_up ?? null, today),
      contactCount: ct?.n ?? 0,
      lastContact: ct
        ? { method: ct.method, note: ct.note, at: new Date(ct.at).toISOString() }
        : null,
      invoices: items,
      allInvoices: (viewsByClient.get(c.id) ?? [])
        .map((v) => ({
          id: v.id,
          number: v.number,
          invoiceDate: v.invoiceDate,
          total: v.total,
          outstanding: v.outstanding,
          status: v.status,
          daysWaiting: daysBetween(v.invoiceDate, today),
          approved: Boolean(v.approved),
        }))
        .sort(
          (a, b) => b.invoiceDate.localeCompare(a.invoiceDate) || b.number.localeCompare(a.number),
        ),
    });
  }

  const waits = unapprovedViews.map((v) => [daysBetween(v.invoiceDate, today), v.total] as const);
  const buckets = WAIT_BUCKETS.map((b) =>
    round2(waits.filter(([d]) => d >= b.min && d <= b.max).reduce((a, [, amt]) => a + amt, 0)),
  );
  return {
    today,
    approved: {
      count: approvedViews.length,
      amount: round2(approvedViews.reduce((a, v) => a + v.total, 0)),
    },
    unapproved: {
      count: unapprovedViews.length,
      amount: round2(unapprovedViews.reduce((a, v) => a + v.total, 0)),
    },
    clients: out,
    buckets,
  };
}
