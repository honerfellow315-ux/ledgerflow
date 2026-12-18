/**
 * Approval follow-ups, server side (no auth here; actions/approvalFollowUps.ts wraps it).
 * Every invoice of a live client is one row, approved or not. An invoice counts as unapproved
 * when its `approved` flag is false (the same flag the Invoices screen uses). Totals are worked
 * out with buildInvoiceViews, like everywhere else.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db } from "./db";
import { clients, creditNotes, invoices, payments } from "../../../drizzle/schema";
import { stripNullsAll } from "./normalize";
import { buildInvoiceViews, round2 } from "../ledger/calc";
import type { Client, CreditNote, Invoice, Payment } from "../ledger/types";
import { followState } from "../followUps/data";
import { londonToday } from "./followUps";
import { WAIT_BUCKETS, type ApprovalRow } from "../approvalFollowUps/data";

export interface ApprovalSet {
  today: string;
  /** One row per invoice (approved and unapproved). */
  rows: ApprovalRow[];
  approved: { count: number; amount: number };
  unapproved: { count: number; amount: number };
  /** How many different clients have at least one unapproved invoice. */
  clientCount: number;
  /** Unapproved amount by days waiting. */
  buckets: number[];
}

function daysBetween(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.max(0, Math.floor((b - a) / 86_400_000));
}

/** `onlyClientId` limits the work to one client (used for one invoice's details). */
export async function loadApprovals(onlyClientId?: string): Promise<ApprovalSet> {
  const today = londonToday();
  const invRows = stripNullsAll(
    await db
      .select()
      .from(invoices)
      .where(
        and(
          isNull(invoices.deletedAt),
          onlyClientId ? eq(invoices.clientId, onlyClientId) : undefined,
        ),
      ),
  ) as unknown as Invoice[];
  const payRows = stripNullsAll(
    await db
      .select()
      .from(payments)
      .where(
        and(
          isNull(payments.deletedAt),
          onlyClientId ? eq(payments.clientId, onlyClientId) : undefined,
        ),
      ),
  ) as unknown as Payment[];
  const cnRows = stripNullsAll(
    await db
      .select()
      .from(creditNotes)
      .where(
        and(
          isNull(creditNotes.deletedAt),
          onlyClientId ? eq(creditNotes.clientId, onlyClientId) : undefined,
        ),
      ),
  ) as unknown as CreditNote[];
  const clientRows = stripNullsAll(
    await db
      .select()
      .from(clients)
      .where(
        and(isNull(clients.deletedAt), onlyClientId ? eq(clients.id, onlyClientId) : undefined),
      ),
  ) as unknown as Client[];

  // Invoices of a deleted client are not shown anywhere else, so they are left out here too.
  const live = new Set(clientRows.map((c) => c.id));
  const nameBy = new Map(clientRows.map((c) => [c.id, c.name]));
  const views = buildInvoiceViews(
    invRows.filter((i) => live.has(i.clientId)),
    payRows,
    clientRows,
    cnRows,
  );

  const stateRes = await db.execute(
    sql`SELECT invoice_id, next_follow_up, promised_date FROM approval_follow_up_invoice_state`,
  );
  const stateBy = new Map(
    (
      stateRes.rows as {
        invoice_id: string;
        next_follow_up: string | null;
        promised_date: string | null;
      }[]
    ).map((r) => [r.invoice_id, r]),
  );
  const contactRes = await db.execute(sql`
    SELECT DISTINCT ON (invoice_id) invoice_id, method, note, at,
           count(*) OVER (PARTITION BY invoice_id)::int AS n
    FROM approval_follow_up_contacts
    WHERE invoice_id IS NOT NULL
    ORDER BY invoice_id, at DESC`);
  const contactBy = new Map(
    (
      contactRes.rows as {
        invoice_id: string;
        method: string;
        note: string;
        at: Date | string;
        n: number;
      }[]
    ).map((r) => [r.invoice_id, r]),
  );

  const rows: ApprovalRow[] = views.map((v) => {
    const st = stateBy.get(v.id);
    const ct = contactBy.get(v.id);
    const approved = Boolean(v.approved);
    const promised = st?.promised_date ?? null;
    return {
      id: v.id,
      clientId: v.clientId,
      client: nameBy.get(v.clientId) ?? "",
      number: v.number,
      invoiceDate: v.invoiceDate,
      approved,
      total: v.total,
      outstanding: v.outstanding,
      status: v.status,
      daysWaiting: daysBetween(v.invoiceDate, today),
      nextFollowUp: st?.next_follow_up ?? null,
      promisedDate: promised,
      promiseMissed: !approved && promised !== null && promised < today,
      state: followState(st?.next_follow_up ?? null, today),
      contactCount: ct?.n ?? 0,
      lastContact: ct
        ? { method: ct.method, note: ct.note, at: new Date(ct.at).toISOString() }
        : null,
    };
  });

  const approvedRows = rows.filter((r) => r.approved);
  const unapprovedRows = rows.filter((r) => !r.approved);
  const buckets = WAIT_BUCKETS.map((b) =>
    round2(
      unapprovedRows
        .filter((r) => r.daysWaiting >= b.min && r.daysWaiting <= b.max)
        .reduce((a, r) => a + r.total, 0),
    ),
  );
  return {
    today,
    rows,
    approved: {
      count: approvedRows.length,
      amount: round2(approvedRows.reduce((a, r) => a + r.total, 0)),
    },
    unapproved: {
      count: unapprovedRows.length,
      amount: round2(unapprovedRows.reduce((a, r) => a + r.total, 0)),
    },
    clientCount: new Set(unapprovedRows.map((r) => r.clientId)).size,
    buckets,
  };
}
