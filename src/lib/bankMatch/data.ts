/**
 * Bank Match: shared types and the matching rules (no database, no browser code here).
 *
 * This is a CHECK only. Nothing here (or on the server) creates or changes a payment or invoice.
 * Money in is compared with every invoice, paid or not. A line is "matched" when exactly one
 * invoice fits the amount AND the bank text (or a recorded payment) points to it.
 */
import { formatMoney, round2 } from "../ledger/calc";

/* ------------------------------ text helpers ------------------------------ */

const PAYMENT_WORDS = new Set([
  "faster",
  "payment",
  "payments",
  "fp",
  "fpi",
  "bacs",
  "chaps",
  "transfer",
  "trf",
  "standing",
  "order",
  "so",
  "credit",
  "cr",
  "dd",
  "bgc",
  "tfr",
  "inv",
  "invoice",
  "ref",
  "from",
  "bank",
  "giro",
  "inward",
  "received",
]);
const NAME_STOP = new Set([
  "ltd",
  "limited",
  "plc",
  "llp",
  "the",
  "and",
  "uk",
  "group",
  "services",
  "service",
  "co",
  "company",
  "of",
]);

/** Upper-case letters and digits only. */
export const squash = (s: string): string => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

const words = (s: string): string[] =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(Boolean);

/** Words that identify a client (its name without Ltd, The, and so on). */
export function nameWords(name: string): string[] {
  const w = words(name).filter((x) => !NAME_STOP.has(x) && x.length > 1);
  return w.length > 0 ? w : words(name);
}

/** True when the invoice number appears in the bank text (ignoring spaces, dashes and case). */
export function textHasInvoiceNumber(text: string, number: string): boolean {
  const n = squash(number);
  // Short numbers such as "A23" must stand alone as a word in the bank text.
  if (n.length < 4) return /[A-Z]/.test(n) && /\d/.test(n) && words(text).includes(n.toLowerCase());
  return squash(text).includes(n);
}

/** The first 2 significant words of the client name are in the bank text. */
export function textHasClientName(text: string, clientName: string): boolean {
  const need = nameWords(clientName).slice(0, 2);
  if (need.length === 0) return false;
  const have = words(text);
  // Banks cut long names short ("INTERNATIO" for "International").
  return need.every((w) => have.some((h) => h === w || (h.length >= 6 && w.startsWith(h))));
}

/* ------------------------------ types ------------------------------ */

export interface InvoiceRef {
  id: string;
  number: string;
  client: string;
  /** Invoice total after credit notes. */
  total: number;
  outstanding: number;
  payments: { date: string; amount: number }[];
}

export interface BankLine {
  id: string;
  statementId: string;
  date: string;
  description: string;
  /** Positive = money in, negative = money out. */
  amount: number;
  categoryId: string | null;
  invoiceId: string | null;
  /** Every invoice this payment covers (the first one is also invoiceId). */
  invoiceIds?: string[];
  matched: boolean;
  /** Recorded as a payment by the earlier version of Bank Match (can be undone). */
  recorded: boolean;
  reason: string;
}

export interface Category {
  id: string;
  name: string;
}

export interface StatementInfo {
  id: string;
  fileName: string;
  lineCount: number;
  uploadedBy: string;
  uploadedAt: string;
  confirmed: number;
}

/* ------------------------------ matching ------------------------------ */

export const sameMoney = (a: number, b: number): boolean => Math.abs(round2(a - b)) < 0.005;

/** The amount is the whole invoice, what is still owed, or a payment recorded on it. */
export const amountFits = (amount: number, inv: InvoiceRef): boolean =>
  sameMoney(amount, inv.total) ||
  sameMoney(amount, inv.outstanding) ||
  inv.payments.some((p) => sameMoney(amount, p.amount));

const near = (a: string, b: string) =>
  Math.abs(Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) <= 7 * 86_400_000;

export function matchStatement(lines: BankLine[], invoices: InvoiceRef[]): BankLine[] {
  const byId = new Map(invoices.map((i) => [i.id, i]));
  // How much of each invoice the lines have already accounted for (never more than its total).
  const used = new Map<string, number>();
  const room = (inv: InvoiceRef, amount: number) =>
    (used.get(inv.id) ?? 0) + amount <= inv.total + 0.005;
  const take = (id: string, amount: number) => used.set(id, (used.get(id) ?? 0) + amount);
  const picked = (l: BankLine) =>
    (l.invoiceIds?.length ? l.invoiceIds : l.invoiceId ? [l.invoiceId] : []).filter((id) =>
      byId.has(id),
    );
  // A payment covering several invoices fills them one after another.
  for (const l of lines) {
    let left = l.amount;
    const ids = picked(l);
    ids.forEach((id, n) => {
      const part = n === ids.length - 1 ? left : Math.min(left, byId.get(id)!.total);
      take(id, part);
      left = round2(left - part);
    });
  }
  // Money from the bank against each invoice, over all its chosen lines (part payments).
  const fromBank = new Map(used);

  const out = new Map<string, BankLine>();
  for (const l of [...lines].sort((a, b) => a.date.localeCompare(b.date))) {
    const done = (matched: boolean, invoiceId: string | null, reason: string) =>
      out.set(l.id, { ...l, matched, invoiceId, reason });
    const ids = picked(l);
    if (ids.length > 0) {
      let reason = l.recorded ? "Recorded earlier as a payment." : "Chosen by you.";
      if (!l.recorded && ids.length > 1) {
        const sum = round2(ids.reduce((t, id) => t + byId.get(id)!.total, 0));
        const gap = round2(l.amount - sum);
        reason += ` ${ids.length} invoices, total ${formatMoney(sum)}${
          sameMoney(gap, 0)
            ? "."
            : `, payment is ${formatMoney(Math.abs(gap))} ${gap > 0 ? "more" : "less"}.`
        }`;
      } else if (!l.recorded) {
        const inv = byId.get(ids[0]!)!;
        const got = round2(fromBank.get(inv.id) ?? 0);
        if (l.amount < inv.total - 0.005)
          reason += ` Part payment: ${formatMoney(got)} of ${formatMoney(inv.total)} from the bank so far.`;
      }
      done(true, ids[0]!, reason);
      continue;
    }
    if (l.amount <= 0) {
      done(false, null, "");
      continue;
    }
    const fits = invoices.filter((i) => amountFits(l.amount, i) && room(i, l.amount));
    const numbered = invoices.filter((i) => textHasInvoiceNumber(l.description, i.number));
    const clued = fits.filter(
      (i) => numbered.includes(i) || textHasClientName(l.description, i.client),
    );
    const paidThen = fits.filter((i) =>
      i.payments.some((p) => sameMoney(p.amount, l.amount) && near(p.date, l.date)),
    );
    const best = [clued.filter((i) => numbered.includes(i)), clued, paidThen].find(
      (list) => list.length > 0,
    );
    if (best?.length === 1) {
      const inv = best[0]!;
      take(inv.id, l.amount);
      done(
        true,
        inv.id,
        numbered.includes(inv)
          ? "Invoice number and amount agree."
          : clued.includes(inv)
            ? "Client name and amount agree."
            : "Same amount and date as a recorded payment.",
      );
    } else if (best) {
      done(false, null, `${best.length} invoices fit this amount. Choose the right one.`);
    } else if (fits.length === 1) {
      done(false, null, `Same amount as ${fits[0]!.number} (${fits[0]!.client}). Please check.`);
    } else if (numbered.length === 1) {
      const n = numbered[0]!;
      done(false, null, `${n.number} is in the text, but its total is ${formatMoney(n.total)}.`);
    } else {
      done(false, null, "No invoice found for this amount.");
    }
  }
  return lines.map((l) => out.get(l.id)!);
}

/* ------------------------------ remembered categories ------------------------------ */

const BANK_CODES = new Set(
  "faster payment payments fp fpi fpo bacs chaps transfer trf tfr standing order so credit debit cr dr dd deb bgc cpt chg card online mobile via ref inv invoice from to bank giro inward received".split(
    " ",
  ),
);

/**
 * Who the money went to or came from, without bank codes, dates and reference numbers. Money in
 * and money out are remembered separately. "" when nothing identifies the payee.
 */
export function payeeKey(description: string, amount: number): string {
  const name = words(description)
    .filter((w) => !BANK_CODES.has(w) && !/\d/.test(w))
    .join(" ")
    .slice(0, 80);
  return name.length < 3 ? "" : `${amount < 0 ? "out" : "in"}:${name}`;
}
