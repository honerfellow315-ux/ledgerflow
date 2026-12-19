/**
 * Holiday Sheet: shared (client + server) types and the calculations of the two sheets.
 * Financial year runs April to March, like the Excel workbook this replaces.
 */

export interface HolidayRow {
  staffId: string;
  name: string;
  ni: string;
  /** Active | P45 | Need P45 | Terminated */
  status: string;
  /** yyyy-mm-dd or "" */
  joinDate: string;
  /** Latest month (yyyy-mm) in which a uniform cost was paid, or "" */
  uniformMonth: string;
  rate: number;
  /** Holiday hours paid through payroll, per month (yyyy-mm). Read-only: comes from payroll. */
  paid: Record<string, number>;
  /** Hand-entered balance (pending) hours, per month (yyyy-mm). */
  balances: Record<string, number>;
}

export interface HolidaySheetData {
  year: number;
  months: string[];
  rows: HolidayRow[];
}

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

/** The 12 months (yyyy-mm) of the financial year that starts in April of `year`. */
export function financialYearMonths(year: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < 12; i++) {
    const m = ((3 + i) % 12) + 1;
    const y = m >= 4 ? year : year + 1;
    out.push(`${y}-${String(m).padStart(2, "0")}`);
  }
  return out;
}

/** The financial year (its April year) that a date falls in. */
export function financialYearOf(date: Date): number {
  return date.getMonth() >= 3 ? date.getFullYear() : date.getFullYear() - 1;
}

/** "2026-11" -> "Nov 2026" */
export function monthShort(month: string): string {
  const [y, m] = month.split("-");
  return `${MONTH_NAMES[Number(m) - 1]?.slice(0, 3) ?? m} ${y}`;
}

/** "2026-11" -> "November-2026" (the label used in the Uniform Paid Month column) */
export function monthLong(month: string): string {
  if (!month) return "";
  const [y, m] = month.split("-");
  return `${MONTH_NAMES[Number(m) - 1] ?? m}-${y}`;
}

export function yearLabel(year: number): string {
  return `Apr ${year} – Mar ${year + 1}`;
}

export interface HolidayTotals {
  /** Last month of the year that has a hand-entered balance, or "" */
  lastEntryMonth: string;
  /** Balance of that month (0 when none entered) */
  latestBalance: number;
  /** Sum of the paid hours of the year */
  taken: number;
  /** Total Holiday (Paid + Balance) */
  total: number;
  /** Total - Taken */
  pending: number;
  /** Taken x hourly rate */
  paidAmount: number;
  /** No holiday | Paid | Overpaid | Pending */
  state: string;
}

export function totalsOf(row: HolidayRow, months: string[]): HolidayTotals {
  let lastEntryMonth = "";
  let latestBalance = 0;
  let taken = 0;
  for (const m of months) {
    const b = row.balances[m];
    if (b !== undefined) {
      lastEntryMonth = m;
      latestBalance = b;
    }
    taken += row.paid[m] ?? 0;
  }
  taken = round2(taken);
  const total = round2(taken + latestBalance);
  const pending = round2(total - taken);
  const state =
    total === 0 && taken === 0
      ? "No holiday"
      : pending === 0
        ? "Paid"
        : pending < 0
          ? "Overpaid"
          : "Pending";
  return {
    lastEntryMonth,
    latestBalance,
    taken,
    total,
    pending,
    paidAmount: round2(taken * (row.rate || 0)),
    state,
  };
}
