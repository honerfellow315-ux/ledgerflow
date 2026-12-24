import { formatDate } from "./calc";
import { processStatusLabel, type CreditNote, type Invoice, type ProcessStatus } from "./types";

/**
 * The lines shown under "Process Status" for one invoice. A linked credit note or additional
 * invoice is listed with its date and number automatically; the status picked by hand is kept
 * when nothing linked already says the same thing.
 */
export function processStatusLines(
  invoice: { id: string; processStatus?: ProcessStatus | undefined },
  invoices: readonly Invoice[],
  creditNotes: readonly CreditNote[],
): string[] {
  const notes = creditNotes
    .filter((n) => n.invoiceId === invoice.id)
    .sort((a, b) => a.date.localeCompare(b.date))
    .map(
      (n) =>
        `Credit note given on ${formatDate(n.date)} - ${n.number}${n.status === "draft" ? " (draft)" : ""}`,
    );
  const extra = invoices
    .filter((i) => i.originalInvoiceId === invoice.id)
    .sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate))
    .map((i) => `Additional invoice given on ${formatDate(i.invoiceDate)} - ${i.number}`);
  const manual = invoice.processStatus;
  const covered =
    (manual === "credit-invoice" && notes.length > 0) ||
    (manual === "additional-invoice" && extra.length > 0);
  return [...notes, ...extra, ...(manual && !covered ? [processStatusLabel(manual)] : [])];
}

export const processStatusText = (...args: Parameters<typeof processStatusLines>): string =>
  processStatusLines(...args).join("; ");
