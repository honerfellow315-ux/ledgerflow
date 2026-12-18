/**
 * Site Sheet rows that are DERIVED from invoices and credit notes.
 *
 * Nothing here is stored or written anywhere: the rows are rebuilt on screen from the existing
 * invoice / credit note data every time, so they always match what was invoiced. No invoice or
 * credit note calculation is changed; the VAT used is the invoice's own already-calculated VAT.
 *
 * - Line Items invoice  -> one row per line (description, qty/rate when the line is ticked "Hours").
 * - Hours x Rate invoice -> one row (or two when there is a payroll split: payroll part + remaining).
 * - Fixed amount invoice -> one row.
 * - Credit note (issued / applied) -> one row with negative amounts.
 */
import {
  creditNoteVat,
  hasPayrollSplit,
  payrollValue,
  round2,
  type InvoiceView,
} from "@/lib/ledger/calc";
import type { Client, CreditNote } from "@/lib/ledger/types";
import type { SiteSheetRow } from "./excel";

export type DerivedSource = "invoice" | "credit-note";

export interface DerivedSiteRow extends SiteSheetRow {
  source: DerivedSource;
  /** yyyy-mm-dd, used only to order the derived rows. */
  sortDate: string;
}

interface Part {
  name: string;
  hours: number | null;
  rate: number | null;
  ex: number;
  /** Fixed VAT for this part; when undefined the invoice VAT is shared out by ex amount. */
  vat?: number;
}

const keyOf = (s: string) => s.trim().toLowerCase();

/** Shares `totalVat` across the parts in proportion to their ex-VAT amount (last part takes the rest). */
function shareVat(parts: Part[], totalVat: number): number[] {
  const fixed = parts.reduce((sum, p) => sum + (p.vat ?? 0), 0);
  const pool = round2(totalVat - fixed);
  const open = parts.filter((p) => p.vat === undefined);
  const openEx = open.reduce((sum, p) => sum + p.ex, 0);
  let given = 0;
  let seen = 0;
  return parts.map((p) => {
    if (p.vat !== undefined) return p.vat;
    seen += 1;
    if (seen === open.length) return round2(pool - given);
    const v = openEx > 0 ? round2((pool * p.ex) / openEx) : 0;
    given = round2(given + v);
    return v;
  });
}

function invoiceParts(v: InvoiceView, fallbackName: string): Part[] {
  const base = v.description?.trim() || fallbackName;
  const lines = v.lineItems ?? [];
  if (lines.length > 0) {
    return lines.map((li) => ({
      name: li.description?.trim() || base,
      hours: li.isHours ? li.quantity : null,
      rate: li.isHours ? li.unitPrice : null,
      ex: round2(li.quantity * li.unitPrice),
    }));
  }
  if (v.hours != null && v.hours > 0) {
    if (hasPayrollSplit(v)) {
      const pHours = Math.min(v.payrollHours ?? 0, v.hours);
      const pEx = payrollValue(v);
      return [
        {
          name: `${base} (payroll hours)`,
          hours: pHours,
          rate: v.payrollRate ?? null,
          ex: pEx,
          vat: 0,
        },
        {
          name: `${base} (remaining hours)`,
          hours: round2(v.hours - pHours),
          rate: v.rate ?? null,
          ex: round2(v.amountExVat - pEx),
        },
      ];
    }
    return [{ name: base, hours: v.hours, rate: v.rate ?? null, ex: v.amountExVat }];
  }
  return [{ name: base, hours: null, rate: null, ex: v.amountExVat }];
}

export function buildDerivedSiteRows(args: {
  invoiceViews: InvoiceView[];
  creditNotes: CreditNote[];
  clients: Client[];
  /** Invoice numbers already present as hand-typed / imported rows; those invoices are not repeated. */
  existingNumbers: Iterable<string>;
}): DerivedSiteRow[] {
  const skip = new Set([...args.existingNumbers].map(keyOf).filter(Boolean));
  const clientName = (id: string) => {
    const c = args.clients.find((x) => x.id === id);
    return c ? c.company || c.name : "";
  };
  const out: DerivedSiteRow[] = [];

  const invoices = [...args.invoiceViews].sort(
    (a, b) => a.invoiceDate.localeCompare(b.invoiceDate) || a.number.localeCompare(b.number),
  );
  for (const v of invoices) {
    if (skip.has(keyOf(v.number))) continue;
    const parts = invoiceParts(v, v.endClient?.trim() || clientName(v.clientId));
    const vats = shareVat(parts, v.vat);
    parts.forEach((p, i) => {
      const vat = vats[i] ?? 0;
      const row: DerivedSiteRow = {
        id: `auto-inv-${v.id}-${i}`,
        position: 0,
        siteName: p.name,
        amountExVat: p.ex,
        vatAmount: vat,
        amountIncVat: round2(p.ex + vat),
        invoiceNumber: v.number,
        source: "invoice",
        sortDate: v.invoiceDate,
      };
      if (p.hours != null) row.hours = p.hours;
      if (p.rate != null) row.rate = p.rate;
      out.push(row);
    });
  }

  const notes = [...args.creditNotes]
    .filter((n) => n.status === "issued" || n.status === "applied")
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
  for (const n of notes) {
    if (skip.has(keyOf(n.number))) continue;
    const linked = n.invoiceId ? args.invoiceViews.find((v) => v.id === n.invoiceId) : undefined;
    const what = n.description?.trim() || n.reason?.trim() || clientName(n.clientId);
    const vat = creditNoteVat(n);
    out.push({
      id: `auto-cn-${n.id}`,
      position: 0,
      siteName: `Credit note${linked ? ` against ${linked.number}` : ""}: ${what}`,
      amountExVat: -round2(n.amountExVat),
      vatAmount: -round2(vat),
      amountIncVat: -round2(n.amountExVat + vat),
      invoiceNumber: n.number,
      source: "credit-note",
      sortDate: n.date,
    });
  }
  return out.sort((a, b) => a.sortDate.localeCompare(b.sortDate));
}
