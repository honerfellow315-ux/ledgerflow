/**
 * Company Stats, server side (no auth here; actions/companyStats.ts checks the user and the
 * company scope, then calls these functions with the scope it found).
 *
 * Billing numbers follow Owner Overview (src/lib/server/ownerOverview.ts):
 *  - the month of an invoice is `serviceMonth` (its Month, else the month of its invoice date);
 *  - billed = invoice amounts ex VAT less issued/applied credit notes (by credit note date);
 *  - outstanding / overdue = buildInvoiceViews + applyClientCredit, overdue = past due date,
 *    so the figures equal Owner Overview, Statements and Follow-ups.
 * Received is the payments recorded against the invoices of that service month.
 *
 * Everything is aggregated in SQL (a fixed number of queries). Only the outstanding / overdue
 * maths runs in JavaScript, and only for clients that still have something unpaid.
 */
import { and, eq, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "./db";
import { clients, creditNotes, invoices, payments } from "../../../drizzle/schema";
import { stripNullsAll } from "./normalize";
import { londonToday } from "./followUps";
import { serviceMonth } from "./ownerOverview";
import { assertScopeAllows, scopeSql, type CompanyScope } from "./companyScope";
import {
  DEDUCTING_CREDIT_STATUSES,
  applyClientCredit,
  buildInvoiceViews,
  round2,
} from "../ledger/calc";
import type { Client, CreditNote, Invoice, Payment } from "../ledger/types";
import {
  emptyBillingTotals,
  emptyPayrollTotals,
  lastMonthsAscending,
  type BillingClientRow,
  type BillingMonth,
  type BillingTotals,
  type CompanyStatsResult,
  type PayrollCompanyRow,
  type PayrollMonth,
  type PayrollTotals,
  type StatsClientOption,
  type StatsCompanyOption,
} from "../companyStats/data";

const num = (v: unknown) => Number(v ?? 0);
const rowsOf = (res: unknown) =>
  ((res as { rows?: Record<string, unknown>[] }).rows ?? []) as Record<string, unknown>[];

const noAccess = (scope: CompanyScope) => !scope.all && scope.ids.length === 0;

/* ------------------------------------------------------------------ options */

/** Billing companies and clients the scope allows (companies have no "active" flag, so true). */
export async function loadBillingOptions(
  scope: CompanyScope,
): Promise<{ billing: StatsCompanyOption[]; clients: StatsClientOption[] }> {
  if (noAccess(scope)) return { billing: [], clients: [] };
  const [companyRes, clientRes] = await Promise.all([
    db.execute(
      sql`SELECT c.id, c.name FROM companies c
          WHERE c.deleted_at IS NULL ${scopeClause(scope, sql`c.id`)}
          ORDER BY c.name`,
    ),
    db.execute(
      sql`SELECT c.id, c.name, c.company_id FROM clients c
          WHERE c.deleted_at IS NULL ${scopeClause(scope, sql`c.company_id`)}
          ORDER BY c.name`,
    ),
  ]);
  return {
    billing: rowsOf(companyRes).map((r) => ({
      id: String(r["id"]),
      name: String(r["name"] ?? ""),
      active: true,
    })),
    clients: rowsOf(clientRes).map((r) => ({
      id: String(r["id"]),
      name: String(r["name"] ?? ""),
      companyId: r["company_id"] == null ? null : String(r["company_id"]),
    })),
  };
}

export async function loadPayrollOptions(scope: CompanyScope): Promise<StatsCompanyOption[]> {
  if (noAccess(scope)) return [];
  const res = await db.execute(
    sql`SELECT c.id, c.name, c.active FROM payroll_companies c
        WHERE true ${scopeClause(scope, sql`c.id`)}
        ORDER BY c.order_index, c.name`,
  );
  return rowsOf(res).map((r) => ({
    id: String(r["id"]),
    name: String(r["name"] ?? ""),
    active: Boolean(r["active"]),
  }));
}

/** `AND <scope condition>` or nothing (scope.all). */
function scopeClause(scope: CompanyScope, column: SQL): SQL {
  const cond = scopeSql(scope, column);
  return cond ? sql`AND ${cond}` : sql``;
}

/* ------------------------------------------------------------------ billing */

interface BillingArgs {
  scope: CompanyScope;
  companyId: string | null;
  clientId: string | null;
  months: number;
}

export async function loadBillingStats(args: BillingArgs): Promise<CompanyStatsResult> {
  const { scope, companyId, clientId } = args;
  // Defence in depth: the action checks this too, but the queries must never run outside the scope.
  if (companyId) assertScopeAllows(scope, companyId);
  const today = londonToday();
  const monthKeys = lastMonthsAscending(args.months, today.slice(0, 7));
  const inPeriod = new Set(monthKeys);

  const monthAcc = new Map<string, BillingMonth>(
    monthKeys.map((m) => [m, { month: m, ...emptyBillingTotals() }]),
  );
  const allTime: BillingTotals = emptyBillingTotals();
  const clientAcc = new Map<string, BillingClientRow>();
  const finish = (): CompanyStatsResult =>
    finishBilling(args, today, monthKeys, monthAcc, allTime, clientAcc);

  if (noAccess(scope)) return finish();

  // A chosen client must exist, be inside the scope and belong to the chosen company.
  if (clientId) {
    const [row] = await db
      .select({ id: clients.id, companyId: clients.companyId })
      .from(clients)
      .where(and(eq(clients.id, clientId), isNull(clients.deletedAt)));
    if (!row) throw new Response("Unknown client", { status: 400 });
    assertScopeAllows(scope, row.companyId);
    if (companyId && row.companyId !== companyId)
      throw new Response("That client does not belong to the chosen company", { status: 400 });
  }

  // Clients (alias c) this request may look at: not deleted, inside the scope, then narrowed.
  const clientWhere: SQL = and(
    sql`c.deleted_at IS NULL`,
    scopeSql(scope, sql`c.company_id`),
    companyId ? sql`c.company_id = ${companyId}` : undefined,
    clientId ? sql`c.id = ${clientId}` : undefined,
  )!;

  const deducting = sql.join(
    (DEDUCTING_CREDIT_STATUSES as readonly string[]).map((s) => sql`${s}`),
    sql`, `,
  );

  // Clients that may still owe something. An invoice is certainly settled when payments reach its
  // largest possible total (ex VAT + full VAT), and a client with only settled invoices has no
  // outstanding and no credit to carry forward (a negative invoice is kept, it creates credit).
  const candidates = sql`
    SELECT DISTINCT i.client_id
    FROM invoices i
    JOIN clients c ON c.id = i.client_id
    LEFT JOIN (SELECT invoice_id, sum(amount) AS paid FROM payments
               WHERE deleted_at IS NULL
                 AND client_id IN (SELECT c.id FROM clients c WHERE ${clientWhere})
               GROUP BY invoice_id) p ON p.invoice_id = i.id
    WHERE i.deleted_at IS NULL AND ${clientWhere}
      AND (i.amount_ex_vat < 0
           OR COALESCE(p.paid, 0)
              < i.amount_ex_vat * (1 + CASE WHEN i.vat_included THEN i.vat_rate / 100 ELSE 0 END) - 0.004)`;

  const [invRes, cnRes, invRows, payRows, cnRows, clientRows] = await Promise.all([
    // Invoices by client and service month (same rule as serviceMonth() in ownerOverview.ts).
    db.execute(sql`
      SELECT i.client_id, c.name AS client_name, c.company_id,
             CASE WHEN i.month ~ '^[0-9]{4}-[0-9]{2}$' THEN i.month ELSE left(i.invoice_date, 7) END AS sm,
             count(*)::int AS n,
             (count(*) FILTER (WHERE i.approved))::int AS approved,
             COALESCE(sum(i.amount_ex_vat), 0)::float8 AS billed,
             COALESCE(sum(i.amount_ex_vat) FILTER (WHERE NOT i.approved), 0)::float8 AS unapproved_billed,
             COALESCE(sum(p.paid), 0)::float8 AS received
      FROM invoices i
      JOIN clients c ON c.id = i.client_id
      LEFT JOIN (SELECT invoice_id, sum(amount) AS paid FROM payments
                 WHERE deleted_at IS NULL
                   AND client_id IN (SELECT c.id FROM clients c WHERE ${clientWhere})
                 GROUP BY invoice_id) p ON p.invoice_id = i.id
      WHERE i.deleted_at IS NULL AND ${clientWhere}
      GROUP BY i.client_id, c.name, c.company_id, sm`),
    // Credit notes that deduct, by client and credit note month (same rule as Owner Overview).
    db.execute(sql`
      SELECT cn.client_id, c.name AS client_name, c.company_id, left(cn.date, 7) AS m,
             count(*)::int AS n, COALESCE(sum(cn.amount_ex_vat), 0)::float8 AS total
      FROM credit_notes cn JOIN clients c ON c.id = cn.client_id
      WHERE cn.deleted_at IS NULL AND cn.status::text IN (${deducting}) AND ${clientWhere}
      GROUP BY cn.client_id, c.name, c.company_id, m`),
    // Whole accounts of the clients that may still owe something (needed for exact credit carry-forward).
    db
      .select()
      .from(invoices)
      .where(and(isNull(invoices.deletedAt), sql`${invoices.clientId} IN (${candidates})`)),
    db
      .select()
      .from(payments)
      .where(and(isNull(payments.deletedAt), sql`${payments.clientId} IN (${candidates})`)),
    db
      .select()
      .from(creditNotes)
      .where(and(isNull(creditNotes.deletedAt), sql`${creditNotes.clientId} IN (${candidates})`)),
    db
      .select()
      .from(clients)
      .where(and(isNull(clients.deletedAt), sql`${clients.id} IN (${candidates})`)),
  ]);

  const clientRow = (id: string, name: string, company: string | null): BillingClientRow => {
    let r = clientAcc.get(id);
    if (!r) {
      r = {
        clientId: id,
        clientName: name,
        companyId: company,
        invoiceCount: 0,
        billed: 0,
        received: 0,
        outstanding: 0,
        overdue: 0,
      };
      clientAcc.set(id, r);
    }
    return r;
  };
  const companyOf = (v: unknown) => (v == null ? null : String(v));

  for (const r of rowsOf(invRes)) {
    const sm = String(r["sm"]);
    const n = num(r["n"]);
    const approved = num(r["approved"]);
    const billed = num(r["billed"]);
    const received = num(r["received"]);
    const unapprovedBilled = num(r["unapproved_billed"]);
    allTime.invoiceCount += n;
    allTime.approvedCount += approved;
    allTime.unapprovedCount += n - approved;
    allTime.unapprovedBilled += unapprovedBilled;
    allTime.billed += billed;
    allTime.received += received;
    const m = monthAcc.get(sm);
    if (!m) continue;
    m.invoiceCount += n;
    m.approvedCount += approved;
    m.unapprovedCount += n - approved;
    m.unapprovedBilled += unapprovedBilled;
    m.billed += billed;
    m.received += received;
    const c = clientRow(
      String(r["client_id"]),
      String(r["client_name"] ?? ""),
      companyOf(r["company_id"]),
    );
    c.invoiceCount += n;
    c.billed += billed;
    c.received += received;
  }

  for (const r of rowsOf(cnRes)) {
    const n = num(r["n"]);
    const total = num(r["total"]);
    allTime.billed -= total;
    allTime.creditNoteCount += n;
    allTime.creditNoteTotal += total;
    const m = monthAcc.get(String(r["m"]));
    if (!m) continue;
    m.billed -= total;
    m.creditNoteCount += n;
    m.creditNoteTotal += total;
    clientRow(
      String(r["client_id"]),
      String(r["client_name"] ?? ""),
      companyOf(r["company_id"]),
    ).billed -= total;
  }

  // Outstanding / overdue right now: same maths as Owner Overview, Statements and Follow-ups.
  const invs = stripNullsAll(invRows) as unknown as Invoice[];
  const pays = stripNullsAll(payRows) as unknown as Payment[];
  const cns = stripNullsAll(cnRows) as unknown as CreditNote[];
  const cls = stripNullsAll(clientRows) as unknown as Client[];
  // buildInvoiceViews scans every payment for every invoice it is given, so it is called once per
  // client (a client's views never depend on another client's rows) to keep the cost linear.
  const group = <T extends { clientId: string }>(rows: T[]) => {
    const out = new Map<string, T[]>();
    for (const r of rows) {
      const list = out.get(r.clientId);
      if (list) list.push(r);
      else out.set(r.clientId, [r]);
    }
    return out;
  };
  const invsBy = group(invs);
  const paysBy = group(pays);
  const cnsBy = group(cns);
  for (const c of cls) {
    const views = buildInvoiceViews(
      invsBy.get(c.id) ?? [],
      paysBy.get(c.id) ?? [],
      [c],
      cnsBy.get(c.id) ?? [],
    );
    const { views: withCredit } = applyClientCredit(views);
    for (const v of withCredit) {
      const owed = v.effectiveOutstanding;
      if (owed <= 0.004) continue;
      const late = v.ageing > 0;
      allTime.outstanding += owed;
      if (late) allTime.overdue += owed;
      const m = monthAcc.get(serviceMonth(v));
      if (!m) continue;
      m.outstanding += owed;
      if (late) m.overdue += owed;
      const row = clientRow(c.id, c.name, c.companyId ?? null);
      row.outstanding += owed;
      if (late) row.overdue += owed;
    }
  }

  return finish();
}

function finishBilling(
  args: BillingArgs,
  today: string,
  monthKeys: string[],
  monthAcc: Map<string, BillingMonth>,
  allTime: BillingTotals,
  clientAcc: Map<string, BillingClientRow>,
): CompanyStatsResult {
  const roundTotals = <T extends BillingTotals>(t: T): T => ({
    ...t,
    unapprovedBilled: round2(t.unapprovedBilled),
    billed: round2(t.billed),
    received: round2(t.received),
    outstanding: round2(t.outstanding),
    overdue: round2(t.overdue),
    creditNoteTotal: round2(t.creditNoteTotal),
  });
  const rows = [...clientAcc.values()]
    .map((r) => ({
      ...r,
      billed: round2(r.billed),
      received: round2(r.received),
      outstanding: round2(r.outstanding),
      overdue: round2(r.overdue),
    }))
    .filter(
      (r) => r.invoiceCount > 0 || r.billed !== 0 || r.received !== 0 || r.outstanding > 0.004,
    )
    .sort((a, b) => b.billed - a.billed || a.clientName.localeCompare(b.clientName));
  return {
    kind: "billing",
    companyId: args.companyId,
    clientId: args.clientId,
    asOf: today,
    months: monthKeys.map((m) => roundTotals(monthAcc.get(m)!)),
    allTime: roundTotals(allTime),
    clients: rows,
  };
}

/* ------------------------------------------------------------------ payroll */

// Hours and amount of one payroll line. Copied from src/lib/actions/dashboardPayroll.ts
// (dashboardPayrollHours) so the figures agree with the dashboard card and the Payroll Sheet screen.
const LINE_HOURS = sql`(l.units_hours + l.dwp_hours + l.bank_holiday_hours)`;
const LINE_AMOUNT = sql`COALESCE(l.fixed_amount, round((l.units_hours + l.bank_holiday_hours) * l.rate + l.dwp_hours * l.dwp_rate + CASE WHEN l.holiday_rate IS NULL THEN 0 ELSE l.holiday_entitlement * l.holiday_rate END, 2))`;

interface PayrollArgs {
  scope: CompanyScope;
  companyId: string | null;
  months: number;
}

export async function loadPayrollStats(args: PayrollArgs): Promise<CompanyStatsResult> {
  const { scope, companyId } = args;
  if (companyId) assertScopeAllows(scope, companyId);
  const today = londonToday();
  const monthKeys = lastMonthsAscending(args.months, today.slice(0, 7));
  const from = monthKeys[0]!;
  const to = monthKeys[monthKeys.length - 1]!;
  const inPeriod = new Set(monthKeys);

  const monthAcc = new Map<string, PayrollMonth>(
    monthKeys.map((m) => [m, { month: m, status: null, ...emptyPayrollTotals() }]),
  );
  const allTime: PayrollTotals = emptyPayrollTotals();
  const result = (companies: PayrollCompanyRow[]): CompanyStatsResult => ({
    kind: "payroll",
    companyId,
    asOf: today,
    months: monthKeys.map((m) => {
      const r = monthAcc.get(m)!;
      return { ...r, hours: round2(r.hours), amount: round2(r.amount) };
    }),
    allTime: { ...allTime, hours: round2(allTime.hours), amount: round2(allTime.amount) },
    companies,
  });
  if (noAccess(scope)) return result([]);

  // Payroll companies this request may look at (sheet alias s, company column s.company_id).
  const sheetWhere: SQL =
    and(
      scopeSql(scope, sql`s.company_id`),
      companyId ? sql`s.company_id = ${companyId}` : undefined,
    ) ?? sql`true`;

  const [sheetRes, staffByMonthRes, staffByCompanyRes, namesRes, timesheetRes] = await Promise.all([
    // One row per sheet (a company has one sheet per month).
    db.execute(sql`
      SELECT s.company_id, s.month, s.status, count(l.id)::int AS lines,
             COALESCE(sum(${LINE_HOURS}), 0)::float8 AS hours,
             COALESCE(sum(${LINE_AMOUNT}), 0)::float8 AS amount
      FROM payroll_sheets s LEFT JOIN payroll_lines l ON l.sheet_id = s.id
      WHERE ${sheetWhere}
      GROUP BY s.company_id, s.month, s.status`),
    // Distinct staff per month, plus an all-history total (the rollup row has a NULL month).
    db.execute(sql`
      SELECT s.month, count(DISTINCT l.staff_id)::int AS staff
      FROM payroll_sheets s JOIN payroll_lines l ON l.sheet_id = s.id
      WHERE ${sheetWhere}
      GROUP BY ROLLUP (s.month)`),
    // Distinct staff per company over the returned period.
    db.execute(sql`
      SELECT s.company_id, count(DISTINCT l.staff_id)::int AS staff
      FROM payroll_sheets s JOIN payroll_lines l ON l.sheet_id = s.id
      WHERE ${sheetWhere} AND s.month >= ${from} AND s.month <= ${to}
      GROUP BY s.company_id`),
    db.execute(sql`
      SELECT s.id AS company_id, s.name FROM payroll_companies s
      WHERE true ${scopeClause(scope, sql`s.id`)}
        ${companyId ? sql`AND s.id = ${companyId}` : sql``}`),
    // Timesheet sheets per month. A sheet belongs to a payroll company only when that is
    // unambiguous: the company whose payroll sheet of the same month has a line for the sheet's
    // staff member, else the one company the staff member is actively in. Anything else is skipped.
    db.execute(sql`
      WITH lc AS (
        SELECT DISTINCT ts.id AS sheet_id, ps.company_id
        FROM timesheet_sheets ts
        JOIN payroll_sheets ps ON ps.month = ts.month
        JOIN payroll_lines pl ON pl.sheet_id = ps.id AND pl.staff_id = ts.staff_id
        WHERE ts.staff_id IS NOT NULL
      ), mc AS (
        SELECT DISTINCT ts.id AS sheet_id, m.company_id
        FROM timesheet_sheets ts
        JOIN payroll_company_staff m ON m.staff_id = ts.staff_id AND m.active
        WHERE ts.staff_id IS NOT NULL AND ts.id NOT IN (SELECT sheet_id FROM lc)
      ), cand AS (SELECT sheet_id, company_id FROM lc UNION ALL SELECT sheet_id, company_id FROM mc),
      one AS (SELECT sheet_id, min(company_id) AS company_id FROM cand
              GROUP BY sheet_id HAVING count(*) = 1)
      SELECT ts.month, count(*)::int AS n
      FROM timesheet_sheets ts JOIN one s ON s.sheet_id = ts.id
      WHERE ${sheetWhere}
      GROUP BY ts.month`),
  ]);

  const names = new Map(
    rowsOf(namesRes).map((r) => [String(r["company_id"]), String(r["name"] ?? "")]),
  );
  const statuses = new Map<string, Set<string>>();
  const perCompany = new Map<string, PayrollCompanyRow>();

  for (const r of rowsOf(sheetRes)) {
    const month = String(r["month"]);
    const hours = num(r["hours"]);
    const amount = num(r["amount"]);
    allTime.sheetCount += 1;
    allTime.hours += hours;
    allTime.amount += amount;
    if (!inPeriod.has(month)) continue;
    const m = monthAcc.get(month)!;
    m.sheetCount += 1;
    m.hours += hours;
    m.amount += amount;
    const set = statuses.get(month) ?? new Set<string>();
    set.add(String(r["status"]));
    statuses.set(month, set);
    const id = String(r["company_id"]);
    const c = perCompany.get(id) ?? {
      companyId: id,
      name: names.get(id) ?? "—",
      staffCount: 0,
      hours: 0,
      amount: 0,
    };
    c.hours += hours;
    c.amount += amount;
    perCompany.set(id, c);
  }
  for (const [month, set] of statuses) {
    if (set.size === 1) monthAcc.get(month)!.status = [...set][0]!;
  }

  for (const r of rowsOf(staffByMonthRes)) {
    if (r["month"] == null) allTime.staffCount = num(r["staff"]);
    else {
      const m = monthAcc.get(String(r["month"]));
      if (m) m.staffCount = num(r["staff"]);
    }
  }
  for (const r of rowsOf(staffByCompanyRes)) {
    const c = perCompany.get(String(r["company_id"]));
    if (c) c.staffCount = num(r["staff"]);
  }
  for (const r of rowsOf(timesheetRes)) {
    const n = num(r["n"]);
    allTime.timesheetCount += n;
    const m = monthAcc.get(String(r["month"]));
    if (m) m.timesheetCount += n;
  }

  const companies = [...perCompany.values()]
    .map((c) => ({ ...c, hours: round2(c.hours), amount: round2(c.amount) }))
    .filter((c) => c.staffCount > 0 || c.hours !== 0 || c.amount !== 0)
    .sort((a, b) => b.amount - a.amount || a.name.localeCompare(b.name));
  return result(companies);
}
