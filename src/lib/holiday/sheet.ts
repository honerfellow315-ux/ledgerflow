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
  /** True when the rate was typed on this sheet. */
  manualRate: boolean;
  /** Names of the payroll companies this guard belongs to (only the selected one when filtered). */
  companies: string[];
  /** Company a typed paid figure is saved to; "" when the guard is in several (pick one first). */
  entryCompanyId: string;
  /** Holiday hours paid per month (yyyy-mm): payroll, unless typed by hand. */
  paid: Record<string, number>;
  /** Months whose paid figure includes a hand-typed entry. */
  manualPaid: Record<string, boolean>;
  /** Hand-entered balance (pending) hours, per month (yyyy-mm). */
  balances: Record<string, number>;
  /** Marked by a person as fully paid for this year: nothing is pending. */
  settled: boolean;
}

export interface HolidaySheetData {
  year: number;
  months: string[];
  /** Payroll companies this user may see, for the company filter. */
  companies: { id: string; name: string }[];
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

/**
 * The typed balance is the holiday DUE for the year, so whatever has been paid in that year
 * (any month) comes off it. `months` are the months on screen (Taken, Holiday Paid);
 * Total, Pending and Status always look at the whole year (`yearMonths`), so a month filter
 * cannot turn a paid guard back into a pending one.
 */
export function totalsOf(
  row: HolidayRow,
  months: string[],
  yearMonths: string[] = months,
): HolidayTotals {
  let lastEntryMonth = "";
  let latestBalance = 0;
  let paidInYear = 0;
  for (const m of yearMonths) {
    const b = row.balances[m];
    if (b !== undefined) {
      lastEntryMonth = m;
      latestBalance = b;
    }
    paidInYear += row.paid[m] ?? 0;
  }
  paidInYear = round2(paidInYear);
  const taken = round2(months.reduce((sum, m) => sum + (row.paid[m] ?? 0), 0));
  // No balance (or 0) typed: nothing is owed, the total is simply what was paid.
  const total = round2(latestBalance > 0 ? latestBalance : paidInYear + latestBalance);
  const pending = row.settled ? 0 : round2(total - paidInYear);
  const state = row.settled
    ? "Paid"
    : total === 0 && paidInYear === 0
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
