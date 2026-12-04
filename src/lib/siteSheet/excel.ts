/**
 * Site Sheet: Excel (.xlsx) import and export. Runs in the browser; nothing here talks to the server.
 * The export uses exactly the headers the import looks for, so Excel -> Excel round-trips cleanly.
 */
import { downloadXlsx, type ExcelColumn } from "@/lib/ledger/excel";
import { readFileToSheets, toNumber, toText, type Cell, type Matrix } from "@/lib/payroll/excel";

/** VAT rate used when a row has hours and rate but no VAT figures. */
export const SITE_SHEET_VAT_RATE = 20;

export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export interface SiteSheetRowInput {
  siteName: string;
  hours: number | null;
  rate: number | null;
  amountExVat: number;
  vatAmount: number;
  amountIncVat: number;
  invoiceNumber: string;
}

export interface SiteSheetRow extends Omit<SiteSheetRowInput, "hours" | "rate"> {
  id: string;
  position: number;
  hours?: number;
  rate?: number;
}

/** Ex VAT from hours x rate, then VAT and Inc VAT from it. */
export function calcAmounts(hours: number | null | undefined, rate: number | null | undefined) {
  const ex = round2((hours ?? 0) * (rate ?? 0));
  const vat = round2((ex * SITE_SHEET_VAT_RATE) / 100);
  return { amountExVat: ex, vatAmount: vat, amountIncVat: round2(ex + vat) };
}

export const SITE_SHEET_COLUMNS: ExcelColumn[] = [
  { header: "Site Name", width: 34 },
  { header: "Hours", width: 10, money: true },
  { header: "Rate / hr", width: 12, money: true },
  { header: "Ex VAT (£)", width: 14, money: true },
  { header: "VAT (£)", width: 14, money: true },
  { header: "Inc VAT (£)", width: 14, money: true },
  { header: "Invoice Number", width: 18 },
];

export interface SiteSheetTotals {
  hours: number;
  amountExVat: number;
  vatAmount: number;
  amountIncVat: number;
}

export function totalsOf(
  rows: Pick<SiteSheetRow, "hours" | "amountExVat" | "vatAmount" | "amountIncVat">[],
): SiteSheetTotals {
  const t = { hours: 0, amountExVat: 0, vatAmount: 0, amountIncVat: 0 };
  for (const r of rows) {
    t.hours += r.hours ?? 0;
    t.amountExVat += r.amountExVat;
    t.vatAmount += r.vatAmount;
    t.amountIncVat += r.amountIncVat;
  }
  return {
    hours: round2(t.hours),
    amountExVat: round2(t.amountExVat),
    vatAmount: round2(t.vatAmount),
    amountIncVat: round2(t.amountIncVat),
  };
}

/** Excel export (the only export). A Total row is added at the bottom; the importer skips it. */
export async function exportSiteSheet(rows: SiteSheetRow[]): Promise<void> {
  const t = totalsOf(rows);
  const body = rows.map((r) => [
    r.siteName,
    r.hours ?? null,
    r.rate ?? null,
    r.amountExVat,
    r.vatAmount,
    r.amountIncVat,
    r.invoiceNumber,
  ]);
  body.push(["Total", t.hours, null, t.amountExVat, t.vatAmount, t.amountIncVat, ""]);
  const stamp = new Date().toISOString().slice(0, 10);
  await downloadXlsx(`site-sheet-${stamp}`, "Site Sheet", SITE_SHEET_COLUMNS, body);
}

/* ------------------------------- import ------------------------------- */

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

type Field = "siteName" | "hours" | "rate" | "ex" | "vat" | "inc" | "invoice";

function fieldOfHeader(header: string): Field | null {
  const h = norm(header);
  if (!h) return null;
  if (h.startsWith("site")) return "siteName";
  if (h.startsWith("hour")) return "hours";
  if (h.startsWith("rate")) return "rate";
  if (h.startsWith("ex vat") || h === "ex") return "ex";
  if (h.startsWith("inc vat") || h === "inc") return "inc";
  if (h === "vat" || h.startsWith("vat ")) return "vat";
  if (h.startsWith("invoice")) return "invoice";
  return null;
}

export interface SiteSheetParse {
  rows: SiteSheetRowInput[];
  skipped: number;
}

function parseMatrix(matrix: Matrix): SiteSheetParse | null {
  for (let r = 0; r < Math.min(matrix.length, 20); r++) {
    const cols = new Map<Field, number>();
    (matrix[r] ?? []).forEach((cell, c) => {
      const f = fieldOfHeader(toText(cell));
      if (f && !cols.has(f)) cols.set(f, c);
    });
    if (!cols.has("siteName") || cols.size < 3) continue;

    const at = (row: Cell[], f: Field): Cell | undefined => {
      const c = cols.get(f);
      return c === undefined ? undefined : row[c];
    };
    const blank = (cell: Cell | undefined) => toText(cell) === "";

    const rows: SiteSheetRowInput[] = [];
    let skipped = 0;
    for (const row of matrix.slice(r + 1)) {
      if (!row || row.every((c) => toText(c) === "")) continue;
      const siteName = toText(at(row, "siteName"));
      if (/^total\b/i.test(siteName)) {
        skipped++;
        continue;
      }
      const hours = blank(at(row, "hours")) ? null : round2(toNumber(at(row, "hours")));
      const rate = blank(at(row, "rate")) ? null : round2(toNumber(at(row, "rate")));
      const hasMoney = !blank(at(row, "ex")) || !blank(at(row, "vat")) || !blank(at(row, "inc"));

      let ex: number;
      let vat: number;
      let inc: number;
      if (hasMoney) {
        ex = blank(at(row, "ex")) ? 0 : round2(toNumber(at(row, "ex")));
        vat = blank(at(row, "vat"))
          ? round2((ex * SITE_SHEET_VAT_RATE) / 100)
          : round2(toNumber(at(row, "vat")));
        inc = blank(at(row, "inc")) ? round2(ex + vat) : round2(toNumber(at(row, "inc")));
      } else {
        ({ amountExVat: ex, vatAmount: vat, amountIncVat: inc } = calcAmounts(hours, rate));
      }
      rows.push({
        siteName,
        hours,
        rate,
        amountExVat: ex,
        vatAmount: vat,
        amountIncVat: inc,
        invoiceNumber: toText(at(row, "invoice")),
      });
    }
    return { rows, skipped };
  }
  return null;
}

/** Reads an .xlsx file and returns its rows (first sheet that has a "Site Name" header). */
export async function parseSiteSheetFile(file: File): Promise<SiteSheetParse> {
  if (!/\.xlsx$/i.test(file.name)) {
    throw new Error("Please choose an Excel .xlsx file.");
  }
  const { sheets } = await readFileToSheets(file);
  for (const s of sheets) {
    const parsed = parseMatrix(s.matrix);
    if (parsed) return parsed;
  }
  throw new Error(
    "Could not find the columns. The first row of the sheet should have: Site Name, Hours, Rate / hr, Ex VAT, VAT, Inc VAT, Invoice Number.",
  );
}
