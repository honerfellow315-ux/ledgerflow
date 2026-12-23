/**
 * Holiday Sheet: Excel (.xlsx) export of both sheets, laid out like the workbook it replaces.
 * Runs in the browser; nothing here talks to the server.
 */
import { monthLong, monthShort, totalsOf, type HolidaySheetData } from "@/lib/holiday/sheet";

/** Stops spreadsheet apps treating text starting with = + - @ as a formula. */
const safe = (v: string) => (/^[=+\-@]/.test(v) ? `'${v}` : v);

const dateOf = (iso: string): Date | string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) : iso;
};

export async function exportHolidayWorkbook(
  data: HolidaySheetData,
  companyName = "",
  yearMonths: string[] = data.months,
): Promise<void> {
  if (typeof window === "undefined") return;
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const monthHeads = data.months.map(monthShort);

  const style = (ws: import("exceljs").Worksheet, headerRow: number) => {
    const head = ws.getRow(headerRow);
    head.font = { bold: true };
    head.eachCell((cell) => {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EDF3" } };
      cell.border = { bottom: { style: "thin", color: { argb: "FF9AA5B1" } } };
      cell.alignment = { vertical: "middle", wrapText: true };
    });
    ws.views = [{ state: "frozen", xSplit: 2, ySplit: headerRow }];
  };

  // Sheet 1: hand-entered balances (+ the auto-filled uniform month)
  const entry = wb.addWorksheet("Holiday Sheet entry");
  entry.addRow([
    "Guard Name",
    "Company",
    "Status",
    "NI Number",
    "Join Date",
    "Uniform Paid Month",
    "Hourly Rate",
    ...monthHeads,
    "Latest Balance (Pending)",
    "Last Entry Month",
  ]);
  for (const r of data.rows) {
    const t = totalsOf(r, data.months, yearMonths);
    const row = entry.addRow([
      safe(r.name),
      safe(r.companies.join(", ")),
      r.status,
      safe(r.ni),
      dateOf(r.joinDate),
      monthLong(r.uniformMonth),
      r.rate || null,
      ...data.months.map((m) => r.balances[m] ?? null),
      t.lastEntryMonth ? t.pending : null,
      t.lastEntryMonth ? monthShort(t.lastEntryMonth) : "",
    ]);
    row.getCell(5).numFmt = "dd/mm/yyyy";
  }
  style(entry, 1);
  entry.columns = [
    { width: 28 },
    { width: 26 },
    { width: 11 },
    { width: 16 },
    { width: 12 },
    { width: 18 },
    { width: 11 },
    ...data.months.map(() => ({ width: 11 })),
    { width: 16 },
    { width: 16 },
  ];

  // Sheet 2: holiday hours paid through payroll (auto) and the totals
  const paid = wb.addWorksheet("Holiday Paid Sheet");
  paid.addRow([
    "Guard Name",
    "Company",
    "Status",
    "NI Number",
    "Join Date",
    "Hourly Rate",
    ...monthHeads,
    "Total Holiday (Paid + Balance)",
    "Taken",
    "Pending",
    "Holiday Paid",
    "Status",
  ]);
  for (const r of data.rows) {
    const t = totalsOf(r, data.months, yearMonths);
    const row = paid.addRow([
      safe(r.name),
      safe(r.companies.join(", ")),
      r.status,
      safe(r.ni),
      dateOf(r.joinDate),
      r.rate || null,
      ...data.months.map((m) => r.paid[m] ?? null),
      t.total,
      t.taken,
      t.pending,
      t.paidAmount,
      t.state,
    ]);
    row.getCell(5).numFmt = "dd/mm/yyyy";
    row.getCell(6 + data.months.length + 4).numFmt = "#,##0.00";
  }
  style(paid, 1);
  paid.columns = [
    { width: 28 },
    { width: 26 },
    { width: 11 },
    { width: 16 },
    { width: 12 },
    { width: 11 },
    ...data.months.map(() => ({ width: 11 })),
    { width: 18 },
    { width: 10 },
    { width: 10 },
    { width: 13 },
    { width: 13 },
  ];

  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const slug = companyName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  a.download = `holiday-sheet-${slug ? `${slug}-` : ""}${data.year}-${data.year + 1}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}
