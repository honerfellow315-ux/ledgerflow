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
import { EXPENSES_EFFECT } from "../payroll/calc";
import {
  DEDUCTING_CREDIT_STATUSES,
  applyClientCredit,
  buildInvoiceViews,
  round2,
} from "../ledger/calc";
import type { Client, CreditNote, Invoice, Payment } from "../ledger/types";
import {
  PROJECTION_FUTURE_MONTHS,
  addMonths,
  emptyBillingTotals,
  emptyPayrollTotals,
  lastMonthsAscending,
  type PaymentProjectionResult,
  type SalaryMonth,
  type SalaryProjectionResult,
  type ProjectionInvoice,
  type ProjectionMatrixRow,
  type ProjectionMonth,
  type ProjectionPayment,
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

/* ------------------------------------------------------------------ payment projection */

interface ProjectionArgs {
  scope: CompanyScope;
  companyId: string | null;
  clientId: string | null;
  /** How many months back (including the current one) the screen shows. */
  months: number;
}

/**
 * Payment Projection: money that arrived per month (by payment date), what is still to arrive
 * per future month (unpaid invoices by due date), and the overdue invoices to chase.
 *
 *  - earned    = invoices billed in the service month (ex VAT) less credit notes dated that month;
 *  - received  = payments dated in that month, whichever invoice month they belong to;
 *  - expected  = unpaid, not-yet-late invoices, placed in the month of their due date;
 *  - overdue   = unpaid invoices past their due date (same maths as Statements / Follow-ups).
 */
export async function loadPaymentProjection(
  args: ProjectionArgs,
): Promise<PaymentProjectionResult> {
  const { scope, companyId, clientId } = args;
  if (companyId) assertScopeAllows(scope, companyId);
  const today = londonToday();
  const thisMonth = today.slice(0, 7);
  // At least two months back, so the previous (complete) month is always there.
  const pastKeys = lastMonthsAscending(Math.max(args.months, 2), thisMonth);
  const futureKeys = lastMonthsAscending(
    PROJECTION_FUTURE_MONTHS + 1,
    addMonths(thisMonth, PROJECTION_FUTURE_MONTHS),
  ).slice(1);
  const allKeys = [...pastKeys, ...futureKeys];
  const firstKey = pastKeys[0]!;
  const lastKey = allKeys[allKeys.length - 1]!;

  const monthAcc = new Map<string, ProjectionMonth>(
    allKeys.map((m) => [
      m,
      {
        month: m,
        phase: m < thisMonth ? "past" : m === thisMonth ? "current" : "future",
        earned: 0,
        received: 0,
        expected: 0,
      },
    ]),
  );
  const matrixAcc = new Map<string, ProjectionMatrixRow>(
    pastKeys.map((m) => [m, { month: m, invoiced: 0, paid: {}, earlier: 0, unpaid: 0 }]),
  );
  const overdue: ProjectionInvoice[] = [];
  const upcoming: ProjectionInvoice[] = [];
  const paymentList: ProjectionPayment[] = [];
  let laterExpected = 0;

  const finish = (): PaymentProjectionResult => {
    const r = (n: number) => round2(n);
    return {
      asOf: today,
      companyId,
      clientId,
      months: allKeys.map((m) => {
        const x = monthAcc.get(m)!;
        return { ...x, earned: r(x.earned), received: r(x.received), expected: r(x.expected) };
      }),
      matrixColumns: pastKeys,
      matrix: pastKeys.map((m) => {
        const x = matrixAcc.get(m)!;
        const paid: Record<string, number> = {};
        for (const [k, v] of Object.entries(x.paid)) paid[k] = r(v);
        return { ...x, invoiced: r(x.invoiced), paid, earlier: r(x.earlier), unpaid: r(x.unpaid) };
      }),
      overdue: overdue.sort(
        (a, b) => a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number),
      ),
      upcoming: upcoming.sort(
        (a, b) => a.dueDate.localeCompare(b.dueDate) || a.number.localeCompare(b.number),
      ),
      overdueTotal: r(overdue.reduce((sum, i) => sum + i.owed, 0)),
      laterExpected: r(laterExpected),
      payments: paymentList,
    };
  };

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
  const SM = sql`CASE WHEN i.month ~ '^[0-9]{4}-[0-9]{2}$' THEN i.month ELSE left(i.invoice_date, 7) END`;

  // Same "may still owe something" shortcut as loadBillingStats.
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

  const [invRes, cnRes, payMonthRes, payListRes, invRows, payRows, cnRows, clientRows] =
    await Promise.all([
      db.execute(sql`
        SELECT ${SM} AS sm, COALESCE(sum(i.amount_ex_vat), 0)::float8 AS billed
        FROM invoices i JOIN clients c ON c.id = i.client_id
        WHERE i.deleted_at IS NULL AND ${clientWhere}
        GROUP BY sm`),
      db.execute(sql`
        SELECT left(cn.date, 7) AS m, COALESCE(sum(cn.amount_ex_vat), 0)::float8 AS total
        FROM credit_notes cn JOIN clients c ON c.id = cn.client_id
        WHERE cn.deleted_at IS NULL AND cn.status::text IN (${deducting}) AND ${clientWhere}
        GROUP BY m`),
      // Money by (invoice service month, payment month).
      db.execute(sql`
        SELECT ${SM} AS sm, left(p.date, 7) AS pm, COALESCE(sum(p.amount), 0)::float8 AS paid
        FROM payments p
        JOIN invoices i ON i.id = p.invoice_id
        JOIN clients c ON c.id = i.client_id
        WHERE p.deleted_at IS NULL AND i.deleted_at IS NULL AND ${clientWhere}
        GROUP BY sm, pm`),
      // The payments themselves, for the month detail.
      db.execute(sql`
        SELECT p.id, p.date, p.amount::float8 AS amount, i.number, c.name AS client_name
        FROM payments p
        JOIN invoices i ON i.id = p.invoice_id
        JOIN clients c ON c.id = i.client_id
        WHERE p.deleted_at IS NULL AND i.deleted_at IS NULL AND ${clientWhere}
          AND left(p.date, 7) >= ${firstKey}
        ORDER BY p.date DESC, p.id`),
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

  for (const r of rowsOf(invRes)) {
    const sm = String(r["sm"]);
    const billed = num(r["billed"]);
    const m = monthAcc.get(sm);
    if (m) m.earned += billed;
    const row = matrixAcc.get(sm);
    if (row) row.invoiced += billed;
  }
  for (const r of rowsOf(cnRes)) {
    const m = monthAcc.get(String(r["m"]));
    if (m) m.earned -= num(r["total"]);
  }
  for (const r of rowsOf(payMonthRes)) {
    // A payment dated after today still counts in the current month.
    const raw = String(r["pm"]);
    const pm = raw > thisMonth ? thisMonth : raw;
    const paid = num(r["paid"]);
    const m = monthAcc.get(pm);
    if (m) m.received += paid;
    const row = matrixAcc.get(String(r["sm"]));
    if (!row) continue;
    if (pm < firstKey) row.earlier += paid;
    else row.paid[pm] = (row.paid[pm] ?? 0) + paid;
  }
  for (const r of rowsOf(payListRes)) {
    paymentList.push({
      id: String(r["id"]),
      date: String(r["date"]),
      amount: round2(num(r["amount"])),
      invoiceNumber: String(r["number"] ?? ""),
      clientName: String(r["client_name"] ?? ""),
    });
  }

  const invs = stripNullsAll(invRows) as unknown as Invoice[];
  const pays = stripNullsAll(payRows) as unknown as Payment[];
  const cns = stripNullsAll(cnRows) as unknown as CreditNote[];
  const cls = stripNullsAll(clientRows) as unknown as Client[];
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
      const sm = serviceMonth(v);
      const row = matrixAcc.get(sm);
      if (row) row.unpaid += owed;
      const item: ProjectionInvoice = {
        invoiceId: v.id,
        number: v.number,
        clientId: c.id,
        clientName: c.name,
        month: sm,
        invoiceDate: v.invoiceDate,
        dueDate: v.dueDate,
        daysLate: v.ageing,
        owed: round2(owed),
      };
      if (v.ageing > 0) {
        overdue.push(item);
        continue;
      }
      upcoming.push(item);
      const dueMonth = v.dueDate.slice(0, 7);
      const m = monthAcc.get(dueMonth);
      if (m) m.expected += owed;
      else if (dueMonth > lastKey) laterExpected += owed;
    }
  }

  return finish();
}

/* ------------------------------------------------------------------ salary cover */

/**
 * Salary sheet totals per month, for the Payment Projection's "Salary cover" panel.
 * Same rules as the Salary Sheet screen (computeEntry):
 *   Total Amount = RSS + ESS + other shift companies + carry forward + expenses effect
 *   Payroll      = sum of the payroll company amounts - tax deduction
 *   Balance      = Total Amount - Payroll - cash payments - deduction
 * The totals are worked out in SQL per staff line (so the sign of each balance is kept), then
 * added per month. Nothing is written. Salary is not split by billing company, so the caller
 * only asks for it when no company / client filter is chosen.
 */
export async function loadSalaryProjection(months: number): Promise<SalaryProjectionResult> {
  const today = londonToday();
  const thisMonth = today.slice(0, 7);
  const pastKeys = lastMonthsAscending(months, thisMonth);
  // The month before the first one shown is needed too: its salary is paid in the first month.
  const firstKey = addMonths(pastKeys[0]!, -1);
  const keys = lastMonthsAscending(months + 1, thisMonth);

  const sign = sql.raw(EXPENSES_EFFECT === "add" ? "1" : EXPENSES_EFFECT === "subtract" ? "-1" : "0");
  const NUM = (expr: SQL) => sql`CASE WHEN ${expr} ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${expr})::numeric ELSE 0 END`;

  const [sheetRes, outRes] = await Promise.all([
    db.execute(sql`
      WITH ent AS (
        SELECT sp.month AS month,
          e.rss_amount + e.ess_amount + e.carry_forward
            + COALESCE((SELECT sum(${NUM(sql`x.v ->> 'amount'`)}) FROM jsonb_each(e.extra) AS x(k, v)), 0)
            + ${sign} * COALESCE((SELECT sum(${NUM(sql`y.v ->> 'amount'`)})
                                  FROM jsonb_array_elements(e.expenses) AS y(v)), 0) AS total_amount,
          COALESCE((SELECT sum(${NUM(sql`z.v`)}) FROM jsonb_each_text(e.payroll) AS z(k, v)), 0)
            - e.tax_deduction AS payroll_total,
          COALESCE((SELECT sum(pay.amount) FROM salary_payments pay WHERE pay.entry_id = e.id), 0) AS cash,
          e.deduction AS deduction
        FROM salary_periods sp
        JOIN salary_entries e ON e.period_id = sp.id
        WHERE sp.month >= ${firstKey} AND sp.month <= ${thisMonth}
      ), bal AS (
        SELECT month, total_amount, payroll_total, cash, deduction,
               round(total_amount - payroll_total - cash - deduction, 2) AS outstanding
        FROM ent
      )
      SELECT month,
             count(*)::int AS lines,
             COALESCE(sum(total_amount), 0)::float8 AS total,
             COALESCE(sum(payroll_total), 0)::float8 AS payroll,
             COALESCE(sum(cash), 0)::float8 AS cash_paid,
             COALESCE(sum(deduction), 0)::float8 AS deductions,
             COALESCE(sum(outstanding) FILTER (WHERE outstanding > 0), 0)::float8 AS to_pay,
             COALESCE(-sum(outstanding) FILTER (WHERE outstanding < 0), 0)::float8 AS overpaid
      FROM bal GROUP BY month`),
    db.execute(sql`
      SELECT left(date, 7) AS m, COALESCE(sum(amount), 0)::float8 AS paid
      FROM salary_payments
      WHERE left(date, 7) >= ${firstKey}
      GROUP BY m`),
  ]);

  const acc = new Map<string, SalaryMonth>(
    keys.map((m) => [
      m,
      {
        month: m,
        hasSheet: false,
        lines: 0,
        total: 0,
        payroll: 0,
        cashPaid: 0,
        deductions: 0,
        toPay: 0,
        overpaid: 0,
        paidOut: 0,
      },
    ]),
  );
  for (const r of rowsOf(sheetRes)) {
    const m = acc.get(String(r["month"]));
    if (!m) continue;
    m.hasSheet = true;
    m.lines = num(r["lines"]);
    m.total = round2(num(r["total"]));
    m.payroll = round2(num(r["payroll"]));
    m.cashPaid = round2(num(r["cash_paid"]));
    m.deductions = round2(num(r["deductions"]));
    m.toPay = round2(num(r["to_pay"]));
    m.overpaid = round2(num(r["overpaid"]));
  }
  for (const r of rowsOf(outRes)) {
    // A payment dated after today still counts in the current month, like Received.
    const raw = String(r["m"]);
    const m = acc.get(raw > thisMonth ? thisMonth : raw);
    if (m) m.paidOut = round2(m.paidOut + num(r["paid"]));
  }
  return { asOf: today, months: keys.map((k) => acc.get(k)!) };
}
