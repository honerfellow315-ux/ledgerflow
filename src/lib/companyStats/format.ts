import { round2 } from "@/lib/ledger/calc";
import type {
  BillingMonth,
  BillingTotals,
  PayrollMonth,
  PayrollTotals,
} from "@/lib/companyStats/data";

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
] as const;

/** yyyy-mm -> { name, year }, or null when the text is not a month. */
function parseMonth(month: string): { name: string; year: string } | null {
  const m = /^(\d{4})-(\d{2})$/.exec(month);
  if (!m) return null;
  const name = MONTH_NAMES[Number(m[2]) - 1];
  return name ? { name, year: m[1]! } : null;
}

/** "2026-10" -> "October 2026" */
export function monthLabel(month: string): string {
  const p = parseMonth(month);
  return p ? `${p.name} ${p.year}` : month;
}

/** "2026-10" -> "Oct 26" (chart axis and tight spaces) */
export function monthShort(month: string): string {
  const p = parseMonth(month);
  return p ? `${p.name.slice(0, 3)} ${p.year.slice(2)}` : month;
}

/** Hours with up to 2 decimals and thousands separators: 1234.5 -> "1,234.5" */
export function hoursText(hours: number): string {
  return (Number.isFinite(hours) ? hours : 0).toLocaleString("en-GB", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
}

/** Whole numbers with thousands separators. */
export function countText(n: number): string {
  return (Number.isFinite(n) ? n : 0).toLocaleString("en-GB", { maximumFractionDigits: 0 });
}

/**
 * Percentage change from `previous` to `current`. Returns null when there is nothing sensible
 * to compare against (previous is zero or either number is not finite).
 */
export function pctChange(current: number, previous: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0) return null;
  return ((current - previous) / Math.abs(previous)) * 100;
}

/** 12.345 -> "12.3%" (always one decimal, no sign). */
export function pctText(pct: number): string {
  return `${Math.abs(pct).toFixed(1)}%`;
}

/** Options for the period select. */
export const PERIOD_OPTIONS = [
  { value: 6, label: "Last 6 months" },
  { value: 12, label: "Last 12 months" },
  { value: 24, label: "Last 24 months" },
] as const;
export const DEFAULT_PERIOD = 12;

/** Total of a list of billing months (the "this period" figures). */
export function sumBilling(months: BillingMonth[]): BillingTotals {
  const t: BillingTotals = {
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
  for (const m of months) {
    t.invoiceCount += m.invoiceCount;
    t.approvedCount += m.approvedCount;
    t.unapprovedCount += m.unapprovedCount;
    t.unapprovedBilled += m.unapprovedBilled;
    t.billed += m.billed;
    t.received += m.received;
    t.outstanding += m.outstanding;
    t.overdue += m.overdue;
    t.creditNoteCount += m.creditNoteCount;
    t.creditNoteTotal += m.creditNoteTotal;
  }
  t.unapprovedBilled = round2(t.unapprovedBilled);
  t.billed = round2(t.billed);
  t.received = round2(t.received);
  t.outstanding = round2(t.outstanding);
  t.overdue = round2(t.overdue);
  t.creditNoteTotal = round2(t.creditNoteTotal);
  return t;
}

/**
 * Total of a list of payroll months. `staffCount` cannot be added up across months (the same
 * person appears every month), so it is the busiest single month instead.
 */
export function sumPayroll(months: PayrollMonth[]): PayrollTotals {
  const t: PayrollTotals = { sheetCount: 0, staffCount: 0, hours: 0, amount: 0, timesheetCount: 0 };
  for (const m of months) {
    t.sheetCount += m.sheetCount;
    t.staffCount = Math.max(t.staffCount, m.staffCount);
    t.hours += m.hours;
    t.amount += m.amount;
    t.timesheetCount += m.timesheetCount;
  }
  t.hours = round2(t.hours);
  t.amount = round2(t.amount);
  return t;
}

/** A billing month with no invoices, money or credit notes at all. */
export function isQuietBillingMonth(m: BillingMonth): boolean {
  return m.invoiceCount === 0 && m.billed === 0 && m.received === 0 && m.creditNoteCount === 0;
}

/** A payroll month with no sheet, hours or pay. */
export function isQuietPayrollMonth(m: PayrollMonth): boolean {
  return m.sheetCount === 0 && m.hours === 0 && m.amount === 0;
}

/** Newest month that has real activity, or null. `months` is oldest -> newest. */
export function latestActive<T>(months: T[], isQuiet: (m: T) => boolean): T | null {
  for (let i = months.length - 1; i >= 0; i--) {
    const m = months[i]!;
    if (!isQuiet(m)) return m;
  }
  return null;
}

/** Sheet status as shown to people: "draft" -> "Draft", null -> "No sheet". */
export function statusLabel(status: string | null): string {
  if (!status) return "No sheet";
  return status.charAt(0).toUpperCase() + status.slice(1);
}
