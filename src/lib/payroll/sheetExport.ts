/**
 * Excel export of a payroll sheet in the "All Payroll Format" layout:
 * summary block, "(Company) PAY ROLL" title, grouped headers (EMPLOYMENT / PERSONAL /
 * BANKING / CONTRACT STATUS / SIA), live formulas (Total Hours, Amount, Age) with cached
 * values, and the same dropdown lists as the original workbook. One tab per month.
 */
import type { CellValue } from "exceljs";
import { formatMonthLabel } from "./calc";
import { lineTotals, sumLines } from "./sheetCalc";
import {
  COMMENT_OPTIONS,
  GENDER_OPTIONS,
  HOURS_ALLOWED_OPTIONS,
  IMMIGRATION_OPTIONS,
  ROLE_OPTIONS,
  SERVICE_OPTIONS,
  ageFromDob,
} from "./staffFields";
import { CONTRACT_STATUSES } from "./types";
import type { PayrollLine, PayrollSheetStaff } from "./sheetTypes";

export interface ExportMonth {
  month: string;
  rows: { line: PayrollLine; staff: PayrollSheetStaff }[];
}

type ColKey =
  | "name"
  | "units"
  | "dwpHours"
  | "bh"
  | "entitlement"
  | "total"
  | "comment"
  | "rate"
  | "dwpRate"
  | "amount"
  | "dob"
  | "age"
  | "gender"
  | "rtw"
  | "rtwExpiry"
  | "ni"
  | "address"
  | "town"
  | "postCode"
  | "uniform"
  | "accHolder"
  | "accNumber"
  | "sortCode"
  | "start"
  | "end"
  | "status"
  | "email"
  | "immigration"
  | "hoursAllowed"
  | "sia"
  | "role"
  | "service"
  | "notes";

const LABELS: Record<ColKey, string> = {
  name: "Employee Name",
  units: "Units (Hours)",
  dwpHours: "DWP Hours",
  bh: "Bank Holiday Hours",
  entitlement: "Holiday Entitlement",
  total: "Total Hours",
  comment: "Comment",
  rate: "Rate",
  dwpRate: "DWP Rate",
  amount: "Amount",
  dob: "DOB",
  age: "Age",
  gender: "Gender",
  rtw: "RTW Share Code",
  rtwExpiry: "Share code Expiry",
  ni: "NI Number",
  address: "Address",
  town: "Town",
  postCode: "Post Code",
  uniform: "Uniform cost",
  accHolder: "Account Holder Name",
  accNumber: "Account Number",
  sortCode: "Sort Code",
  start: "Employment Start Date",
  end: "End Date",
  status: "Status",
  email: "Email",
  immigration: "Immigration Status",
  hoursAllowed: "Hours of Work Allowed",
  sia: "Sia Number",
  role: "Role",
  service: "Services Type",
  notes: "Notes",
};

const WIDTHS: Record<ColKey, number> = {
  name: 30,
  units: 11,
  dwpHours: 11,
  bh: 12,
  entitlement: 12,
  total: 11,
  comment: 20,
  rate: 10,
  dwpRate: 11,
  amount: 12,
  dob: 12,
  age: 6,
  gender: 9,
  rtw: 16,
  rtwExpiry: 14,
  ni: 15,
  address: 30,
  town: 14,
  postCode: 11,
  uniform: 9,
  accHolder: 22,
  accNumber: 14,
  sortCode: 10,
  start: 14,
  end: 12,
  status: 11,
  email: 28,
  immigration: 24,
  hoursAllowed: 18,
  sia: 18,
  role: 15,
  service: 18,
  notes: 32,
};

/**
 * Column order of the sheet. The DWP site columns are only present when DWP is on for the
 * company (or the sheet already holds DWP figures), and then sit right next to the hours and the
 * rate, exactly like on screen. Without DWP the layout is the original "All Payroll Format".
 */
function columnsFor(withDwp: boolean): ColKey[] {
  const cols: ColKey[] = ["name", "units"];
  if (withDwp) cols.push("dwpHours");
  cols.push("bh", "entitlement", "total", "comment", "rate");
  if (withDwp) cols.push("dwpRate");
  cols.push(
    "amount",
    "dob",
    "age",
    "gender",
    "rtw",
    "rtwExpiry",
    "ni",
    "address",
    "town",
    "postCode",
    "uniform",
    "accHolder",
    "accNumber",
    "sortCode",
    "start",
    "end",
    "status",
    "email",
    "immigration",
    "hoursAllowed",
    "sia",
    "role",
    "service",
    "notes",
  );
  return cols;
}

const GROUP_RANGES: { label: string; from: ColKey; to: ColKey }[] = [
  { label: "EMPLOYMENT", from: "units", to: "amount" },
  { label: "PERSONAL", from: "dob", to: "uniform" },
  { label: "BANKING", from: "accHolder", to: "sortCode" },
  { label: "CONTRACT STATUS", from: "start", to: "hoursAllowed" },
  { label: "SIA", from: "sia", to: "service" },
];

/** Spreadsheet column letters for a 1-based index (1 = A, 27 = AA). */
const letter = (n: number): string => {
  let out = "";
  for (let x = n; x > 0; x = Math.floor((x - 1) / 26))
    out = String.fromCharCode(65 + ((x - 1) % 26)) + out;
  return out;
};

const FIRST = 9;
const list = (xs: readonly string[]) => `"${xs.join(",")}"`;

const isoToDate = (iso: string | undefined): Date | null => {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y ?? 1970, (m ?? 1) - 1, d ?? 1));
};

/** Excel sheet names: max 31 chars, none of  : \ / ? * [ ] */
const tabName = (s: string, used: Set<string>): string => {
  const base = s.replace(/[:\\/?*[\]]/g, " ").slice(0, 31) || "Sheet";
  let name = base;
  let i = 2;
  while (used.has(name.toLowerCase())) name = `${base.slice(0, 28)} ${i++}`;
  used.add(name.toLowerCase());
  return name;
};

/** Builds the workbook (no browser APIs, so it can be tested on its own). */
export async function buildPayrollWorkbook(
  companyName: string,
  months: readonly ExportMonth[],
  withStaffDetails: boolean,
  withDwp = false,
) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  const used = new Set<string>();

  // a sheet that already holds DWP figures always gets the DWP columns, so nothing is lost
  const dwpOn =
    withDwp ||
    months.some((m) => m.rows.some((r) => (r.line.dwpHours ?? 0) > 0 || (r.line.dwpRate ?? 0) > 0));
  const cols = columnsFor(dwpOn);
  const idx = (k: ColKey): number => cols.indexOf(k) + 1;
  const L = (k: ColKey): string => letter(idx(k));

  for (const m of months) {
    const ws = wb.addWorksheet(tabName(formatMonthLabel(m.month), used), {
      views: [{ state: "frozen", xSplit: 1, ySplit: 8 }],
    });
    const rows = [...m.rows].sort((a, b) => a.staff.name.localeCompare(b.staff.name));
    const last = FIRST + Math.max(rows.length, 1) - 1;
    const totals = sumLines(rows.map((r) => r.line));

    // summary block
    ws.mergeCells("A1:A2");
    ws.getCell("A1").value = "Total Working hours";
    ws.mergeCells("B1:B2");
    ws.getCell("B1").value = {
      formula: `SUM(${L("total")}${FIRST}:${L("total")}${last})`,
      result: totals.totalHours,
    };
    ws.mergeCells("A3:A4");
    ws.getCell("A3").value = "Total Amount";
    ws.mergeCells("B3:B4");
    ws.getCell("B3").value = {
      formula: `SUM(${L("amount")}${FIRST}:${L("amount")}${last})`,
      result: totals.amount,
    };
    ws.getCell("B3").numFmt = "£#,##0.00";
    const titleFrom = `${L("amount")}2`;
    ws.mergeCells(`${titleFrom}:${letter(idx("amount") + 2)}4`);
    ws.getCell(titleFrom).value = `${companyName} PAY ROLL`;
    ws.getCell(titleFrom).font = { bold: true, size: 16 };
    ws.getCell(titleFrom).alignment = { horizontal: "center", vertical: "middle" };
    for (const a of ["A1", "A3"]) ws.getCell(a).font = { bold: true };
    for (const a of ["A1", "B1", "A3", "B3"])
      ws.getCell(a).alignment = {
        vertical: "middle",
        horizontal: a.startsWith("A") ? "left" : "right",
      };

    // group headers (row 7)
    for (const g of GROUP_RANGES) {
      ws.mergeCells(7, idx(g.from), 7, idx(g.to));
      const c = ws.getCell(7, idx(g.from));
      c.value = g.label;
      c.font = { bold: true, color: { argb: "FFFFFFFF" } };
      c.alignment = { horizontal: "center" };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1F3A5F" } };
    }
    // column headers (row 8)
    const head = ws.getRow(8);
    cols.forEach((k, i) => {
      const c = head.getCell(i + 1);
      c.value = LABELS[k];
      c.font = { bold: true };
      c.alignment = { wrapText: true, vertical: "middle", horizontal: "center" };
      c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE8EEF6" } };
      c.border = { bottom: { style: "thin" } };
    });
    head.height = 32;

    rows.forEach(({ line, staff }, i) => {
      const r = FIRST + i;
      const t = lineTotals(line);
      const d = withStaffDetails;
      const dob = d ? isoToDate(staff.dob) : null;
      const age = d ? ageFromDob(staff.dob) : "";
      const row = ws.getRow(r);
      const set = (k: ColKey, v: CellValue) => {
        row.getCell(idx(k)).value = v;
      };
      const cell = (k: ColKey) => row.getCell(idx(k));
      const at = (k: ColKey) => `${L(k)}${r}`;

      set("name", staff.name);
      set("units", line.unitsHours);
      set("bh", line.bankHolidayHours);
      set("entitlement", line.holidayEntitlement || null);
      if (dwpOn) {
        set("dwpHours", line.dwpHours ?? 0);
        set("dwpRate", line.dwpRate ?? 0);
        cell("dwpHours").numFmt = "0.00";
        cell("dwpRate").numFmt = "£#,##0.00";
      }
      const hoursParts = [at("bh"), at("units"), ...(dwpOn ? [at("dwpHours")] : [])];
      set("total", { formula: hoursParts.join("+"), result: t.totalHours });
      set("comment", line.comment || null);
      set("rate", line.rate);
      // normal line: live formula. Fixed pay / paid holiday: the real figure (the formula would not match)
      const amountFormula = `${at("rate")}*(${at("units")}+${at("bh")})${
        dwpOn ? `+${at("dwpRate")}*${at("dwpHours")}` : ""
      }+${at("uniform")}`;
      set(
        "amount",
        line.fixedAmount != null || line.holidayRate != null
          ? t.amount
          : { formula: amountFormula, result: t.amount },
      );
      set("uniform", line.uniformCost ?? 0);
      cell("uniform").numFmt = "0.00";
      set("dob", dob);
      set(
        "age",
        dob
          ? {
              formula: `IF(${at("dob")}="","",DATEDIF(${at("dob")},TODAY(),"Y"))`,
              result: age === "" ? "" : age,
            }
          : null,
      );
      set("gender", staff.gender ?? null);
      if (d) {
        set("rtw", staff.rtwShareCode ?? null);
        set("rtwExpiry", isoToDate(staff.shareCodeExpiry));
        set("ni", staff.ni || null);
        set("address", staff.address ?? null);
        set("town", staff.town ?? null);
        set("postCode", staff.postCode ?? null);

        set("accHolder", staff.accountHolderName ?? null);
        // kept as text so leading zeros in account numbers / sort codes survive
        set("accNumber", staff.accountNumber ?? null);
        set("sortCode", staff.sortCode ?? null);
        set("start", isoToDate(staff.employmentStartDate));
        set("end", isoToDate(staff.employmentEndDate));
        set("email", staff.email ?? null);
        set("immigration", staff.immigrationStatus ?? null);
        set("sia", staff.siaNumber ?? null);
        set("notes", staff.notes || null);
        cell("notes").alignment = { wrapText: true, vertical: "top" };
      }
      set("status", staff.contractStatus ?? null);
      set("hoursAllowed", staff.hoursAllowed ?? null);
      set("role", staff.role ?? null);
      set("service", staff.serviceType ?? null);

      for (const k of ["units", "bh", "entitlement", "total"] as const) cell(k).numFmt = "0.00";
      cell("rate").numFmt = "£#,##0.00";
      cell("amount").numFmt = "£#,##0.00";
      for (const k of ["dob", "rtwExpiry", "start", "end"] as const) cell(k).numFmt = "dd/mm/yyyy";
      for (const k of ["accNumber", "sortCode"] as const) cell(k).numFmt = "@";
    });

    // dropdowns, same lists as the original workbook
    const dv = (k: ColKey, formula: string) => {
      for (let r = FIRST; r <= Math.max(last, FIRST + 200); r++) {
        ws.getCell(`${L(k)}${r}`).dataValidation = {
          type: "list",
          allowBlank: true,
          formulae: [formula],
        };
      }
    };
    dv("comment", list(COMMENT_OPTIONS));
    dv("gender", list(GENDER_OPTIONS));
    dv("status", list(CONTRACT_STATUSES));
    dv("immigration", list(IMMIGRATION_OPTIONS));
    dv("hoursAllowed", list(HOURS_ALLOWED_OPTIONS));
    dv("role", list(ROLE_OPTIONS));
    dv("service", list(SERVICE_OPTIONS));

    cols.forEach((k, i) => {
      ws.getColumn(i + 1).width = WIDTHS[k];
    });
    ws.autoFilter = { from: { row: 8, column: 1 }, to: { row: 8, column: cols.length } };
  }

  return wb;
}

export async function exportPayrollWorkbook(
  companyName: string,
  months: readonly ExportMonth[],
  withStaffDetails: boolean,
  withDwp = false,
): Promise<void> {
  const wb = await buildPayrollWorkbook(companyName, months, withStaffDetails, withDwp);
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  const first = months[0];
  a.download = `${companyName} Payroll${first ? ` ${formatMonthLabel(first.month)}` : ""}.xlsx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
