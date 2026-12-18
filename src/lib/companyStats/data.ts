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
