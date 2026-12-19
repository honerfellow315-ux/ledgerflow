/**
 * Company Stats: types shared by the server (src/lib/server/companyStats.ts) and the screen.
 * Types and tiny pure helpers only, no server imports, so the browser can import this file.
 *
 * Plain rules, so nobody is surprised:
 *  - A BILLING month is the invoice's service month (its Month; if it has none, the month of its
 *    invoice date). Billed = invoice amounts ex VAT less issued/applied credit notes dated in
 *    that month, exactly like Owner Overview.
 *  - Received (billing) = payments recorded against the invoices of that service month (VAT included).
 *  - Outstanding / overdue = right now, worked out like Statements / Follow-ups / Owner Overview.
 *  - A PAYROLL month is the payroll sheet's month.
 */

export type StatsKind = "billing" | "payroll";

export interface StatsCompanyOption {
  id: string;
  name: string;
  active: boolean;
}
export interface StatsClientOption {
  id: string;
  name: string;
  companyId: string | null;
}

export interface StatsOptions {
  billing: StatsCompanyOption[]; // billing companies THIS user may see
  payroll: StatsCompanyOption[]; // payroll companies THIS user may see
  clients: StatsClientOption[]; // clients visible to this user (billing scope applied)
  canSeeBilling: boolean; // reports.view AND invoices.view
  canSeePayroll: boolean; // reports.view AND payroll.view
}

export interface BillingTotals {
  invoiceCount: number;
  approvedCount: number;
  unapprovedCount: number;
  unapprovedBilled: number; // invoice amounts (ex VAT) of the unapproved invoices
  billed: number; // invoice totals (same money rules as Owner Overview)
  received: number; // payments received against those invoices
  outstanding: number; // as of today
  overdue: number; // as of today, past due date
  creditNoteCount: number;
  creditNoteTotal: number;
}
export interface BillingMonth extends BillingTotals {
  month: string; // yyyy-mm = service month (same rule as `serviceMonth` in src/lib/server/ownerOverview.ts)
}

export interface PayrollTotals {
  sheetCount: number; // payroll sheets in the period
  staffCount: number; // distinct staff with a line
  hours: number; // units + DWP + bank-holiday hours (same as dashboardPayroll.ts)
  amount: number; // same formula as dashboardPayroll.ts
  timesheetCount: number; // timesheet sheets uploaded for the month; 0 if they cannot be linked to a payroll company
}
export interface PayrollMonth extends PayrollTotals {
  month: string;
  status: string | null; // sheet status, null = no sheet
}

export interface BillingClientRow {
  clientId: string;
  clientName: string;
  companyId: string | null;
  invoiceCount: number;
  billed: number;
  received: number;
  outstanding: number;
  overdue: number;
}
export interface PayrollCompanyRow {
  companyId: string;
  name: string;
  staffCount: number;
  hours: number;
  amount: number;
}

export type CompanyStatsResult =
  | {
      kind: "billing";
      companyId: string | null;
      clientId: string | null;
      asOf: string;
      months: BillingMonth[];
      allTime: BillingTotals;
      clients: BillingClientRow[];
    }
  | {
      kind: "payroll";
      companyId: string | null;
      asOf: string;
      months: PayrollMonth[];
      allTime: PayrollTotals;
      companies: PayrollCompanyRow[];
    };

/** Longest period the screen can ask for. */
export const MAX_STATS_MONTHS = 36;
export const DEFAULT_STATS_MONTHS = 12;

export function emptyBillingTotals(): BillingTotals {
  return {
    invoiceCount: 0,
    approvedCount: 0,
    unapprovedCount: 0,
    unapprovedBilled: 0,
    billed: 0,
    received: 0,
    outstanding: 0,
    overdue: 0,
    creditNoteCount: 0,
    creditNoteTotal: 0,
  };
}

export function emptyPayrollTotals(): PayrollTotals {
  return { sheetCount: 0, staffCount: 0, hours: 0, amount: 0, timesheetCount: 0 };
}

/** `n` month keys (yyyy-mm), oldest first, ending with `todayYm` (also yyyy-mm). */
export function lastMonthsAscending(n: number, todayYm: string): string[] {
  const y = Number(todayYm.slice(0, 4));
  const m = Number(todayYm.slice(5, 7)) - 1;
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    out.push(new Date(Date.UTC(y, m - i, 1)).toISOString().slice(0, 7));
  }
  return out;
}

/* ------------------------------------------------------------------ payment projection */

/** How many months after the current one the projection looks ahead. */
export const PROJECTION_FUTURE_MONTHS = 6;

/** `ym` (yyyy-mm) moved by `n` months (n may be negative). */
export function addMonths(ym: string, n: number): string {
  const y = Number(ym.slice(0, 4));
  const m = Number(ym.slice(5, 7)) - 1;
  return new Date(Date.UTC(y, m + n, 1)).toISOString().slice(0, 7);
}

export interface ProjectionMonth {
  month: string; // yyyy-mm
  phase: "past" | "current" | "future";
  earned: number; // work billed in this service month (ex VAT, less credit notes). 0 for future months
  received: number; // money that actually arrived in this month (by payment date)
  expected: number; // unpaid invoices that fall due in this month and are not late yet
}

export interface ProjectionMatrixRow {
  month: string; // invoice (service) month
  invoiced: number; // invoice amounts ex VAT
  paid: Record<string, number>; // payment month (yyyy-mm) -> money received for this invoice month
  earlier: number; // paid before the first month shown
  unpaid: number; // still owed today (overdue or not yet due)
}

export interface ProjectionInvoice {
  invoiceId: string;
  number: string;
  clientId: string;
  clientName: string;
  month: string; // service month
  invoiceDate: string;
  dueDate: string;
  daysLate: number; // 0 when not late yet
  owed: number; // still to receive, after credit
}

export interface ProjectionPayment {
  id: string;
  date: string; // yyyy-mm-dd
  amount: number;
  invoiceNumber: string;
  clientName: string;
}

export interface PaymentProjectionResult {
  asOf: string;
  companyId: string | null;
  clientId: string | null;
  months: ProjectionMonth[]; // oldest -> newest, past months, the current month, then future months
  matrixColumns: string[]; // payment months shown in the matrix
  matrix: ProjectionMatrixRow[]; // oldest -> newest
  overdue: ProjectionInvoice[]; // past due date, oldest due date first
  upcoming: ProjectionInvoice[]; // not due yet, earliest due date first
  overdueTotal: number;
  laterExpected: number; // not due yet and due after the last month shown
  payments: ProjectionPayment[]; // payments dated inside the shown period, newest first
}

/* ------------------------------------------------------------------ salary cover */

/**
 * One salary-sheet month, added up over every staff line (same maths as `computeEntry` in
 * src/lib/payroll/calc.ts). The salary of a month is normally paid out of the money that arrives
 * in the NEXT month, so the screen sets "salary of November" next to "money in December".
 */
export interface SalaryMonth {
  month: string; // yyyy-mm = salary sheet month (the month the work was done)
  hasSheet: boolean; // false = no salary sheet for this month yet
  lines: number; // staff lines on the sheet
  total: number; // Total Amount of the sheet (shifts + carry forward + expenses effect)
  payroll: number; // part paid through payroll (after tax deduction)
  cashPaid: number; // part paid by cash / bank transfer so far (P1, P2, ...)
  deductions: number; // deductions taken off
  toPay: number; // still to pay: sum of the positive balances
  overpaid: number; // paid too much: sum of the negative balances (shown as a positive number)
  paidOut: number; // salary cash that LEFT in this calendar month, whichever sheet month it was for
}

export interface SalaryProjectionResult {
  asOf: string;
  months: SalaryMonth[]; // oldest -> newest, one month before the first projection month up to the current month
}
