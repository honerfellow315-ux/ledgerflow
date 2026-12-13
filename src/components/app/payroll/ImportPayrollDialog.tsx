import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Field } from "@/components/app/Field";
import { importPayrollSheet } from "@/lib/actions/payroll";
import { readFileToSheets, type SheetMatrix } from "@/lib/payroll/excel";
import { parseStaffDetails } from "@/lib/payroll/detailsImport";
import {
  detailsRowToImportRow,
  parsePayrollSheet,
  type PayrollImportMatch,
  type PayrollImportLineAction,
  type PayrollImportParse,
  type PayrollImportResult,
} from "@/lib/payroll/sheetImport";
import { formatMonthLabel } from "@/lib/payroll/calc";
import { errorMessage } from "@/lib/payroll/queries";
import { useRefreshPayroll } from "@/lib/payroll/sheetQueries";
import { formatMoney } from "@/lib/ledger/calc";

const FILE_ACCEPT = ".xlsx,.csv";

const MATCH_LABEL: Record<PayrollImportMatch, string> = {
  matched: "On file",
  new: "New staff",
  notFound: "Not found",
  ambiguous: "Same name twice",
  niConflict: "NI differs",
  notOnSheet: "Not on this sheet",
};

const LINE_LABEL: Record<PayrollImportLineAction, string> = {
  add: "Add",
  update: "Update",
  unchanged: "No change",
  skip: "Kept as is",
  none: "Skipped",
};

const num = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(2));

/**
 * Brings an "All Payroll Format" Excel file into the open payroll sheet: hours, bank holiday hours,
 * holiday entitlement, comment and rate go on the sheet; the personal / banking / contract / SIA
 * columns fill empty staff fields (or create the staff). Always shows a preview first — nothing is
 * written until "Import" is pressed.
 */
export function ImportPayrollDialog({
  open,
  onOpenChange,
  sheetId,
  companyName,
  month,
  canCreateStaff,
  canEditStaff,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  sheetId: string;
  companyName: string;
  month: string;
  canCreateStaff: boolean;
  canEditStaff: boolean;
}) {
  const refresh = useRefreshPayroll();
  const [fileName, setFileName] = useState("");
  const [tabs, setTabs] = useState<{ name: string; parse: PayrollImportParse }[]>([]);
  const [tab, setTab] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);

  const [updateExisting, setUpdateExisting] = useState(true);
  const [createMissing, setCreateMissing] = useState(true);
  const [fillDetails, setFillDetails] = useState(true);
  // true when the file holds only NI + personal details (no hours): matched people on this sheet get their details filled
  const [detailsOnly, setDetailsOnly] = useState(false);
  const [overwriteDetails, setOverwriteDetails] = useState(false);

  const [preview, setPreview] = useState<PayrollImportResult | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const runId = useRef(0);

  const parse = useMemo(() => tabs.find((t) => t.name === tab)?.parse ?? null, [tabs, tab]);
  const rows = parse?.rows;

  function reset() {
    setFileName("");
    setTabs([]);
    setTab("");
    setError("");
    setPreview(null);
    setDetailsOnly(false);
  }

  useEffect(() => {
    if (!open) reset();
  }, [open]);

  async function onFile(file: File | undefined) {
    reset();
    if (!file) return;
    setFileName(file.name);
    setReading(true);
    try {
      const { sheets } = await readFileToSheets(file);
      let parsed = sheets
        .map((s: SheetMatrix) => ({ name: s.name, parse: parsePayrollSheet(s.matrix) }))
        .filter((t) => t.parse.found);
      let onlyDetails = false;
      if (parsed.length === 0) {
        // no hours columns: maybe a details-only file (Employee Name + NI Number + address, post code, bank ...)
        parsed = sheets
          .map((s: SheetMatrix) => ({ name: s.name, details: parseStaffDetails(s.matrix) }))
          .filter((t) => t.details.found && t.details.rows.length > 0)
          .map((t) => ({
            name: t.name,
            parse: {
              rows: t.details.rows.map(detailsRowToImportRow),
              skippedRows: t.details.skippedRows,
              duplicates: [],
              mergedRows: 0,
              mismatches: [],
              invalid: t.details.invalid,
              found: true,
            } as PayrollImportParse,
          }));
        onlyDetails = parsed.length > 0;
      }
      if (parsed.length === 0) {
        setError(
          "This file was not recognised. It needs a header row with “Employee Name” and “NI Number” (details file), or “Employee Name” and “Units (Hours)” (All Payroll Format).",
        );
        return;
      }
      setDetailsOnly(onlyDetails);
      setTabs(parsed);
      // prefer the tab named after this sheet's month ("August 2026"), else the first one
      const label = formatMonthLabel(month).toLowerCase();
      setTab((parsed.find((t) => t.name.trim().toLowerCase() === label) ?? parsed[0]!).name);
    } catch (err) {
      setError(errorMessage(err, "Could not read that file."));
    } finally {
      setReading(false);
    }
  }

  // live preview: re-reads the database every time the file, tab or an option changes
  useEffect(() => {
    if (!open || !rows || rows.length === 0) {
      setPreview(null);
      return;
    }
    const id = ++runId.current;
    setPreviewing(true);
    importPayrollSheet({
      data: {
        sheetId,
        apply: false,
        createMissing: createMissing && canCreateStaff,
        updateExisting,
        fillDetails: fillDetails && canEditStaff,
        detailsOnly,
        overwriteDetails: detailsOnly && overwriteDetails && canEditStaff,
        rows,
      },
    })
      .then((res) => {
        if (id === runId.current) setPreview(res);
      })
      .catch((err) => {
        if (id !== runId.current) return;
        setPreview(null);
        setError(errorMessage(err, "Could not check the file."));
      })
      .finally(() => {
        if (id === runId.current) setPreviewing(false);
      });
  }, [
    open,
    rows,
    sheetId,
    createMissing,
    updateExisting,
    fillDetails,
    detailsOnly,
    overwriteDetails,
    canCreateStaff,
    canEditStaff,
  ]);

  async function doImport() {
    if (!rows || !preview) return;
    setImporting(true);
    try {
      const res = await importPayrollSheet({
        data: {
          sheetId,
          apply: true,
          createMissing: createMissing && canCreateStaff,
          updateExisting,
          fillDetails: fillDetails && canEditStaff,
          detailsOnly,
          overwriteDetails: detailsOnly && overwriteDetails && canEditStaff,
          rows,
        },
      });
      await refresh();
      toast.success(
        detailsOnly
          ? `Details filled for ${res.filledStaff} people (${res.filledFields} fields).`
          : `Imported: ${res.added} added, ${res.updated} updated${res.created ? `, ${res.created} new staff` : ""}.`,
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(errorMessage(err, "Import failed."));
    } finally {
      setImporting(false);
    }
  }

  const problems = preview
    ? preview.rows.filter((r) =>
        ["notFound", "ambiguous", "niConflict", "notOnSheet"].includes(r.match),
      )
    : [];
  const writes = preview
    ? preview.added + preview.updated + preview.created + preview.filledStaff
    : 0;
  const invalidList = parse ? Object.entries(parse.invalid) : [];
  // DWP columns appear in the preview only when the file brings DWP hours or a DWP rate
  const previewHasDwp = (preview?.rows ?? []).some((r) => r.dwpHours > 0 || r.dwpRate > 0);

  return (
    <Dialog open={open} onOpenChange={(v) => !importing && onOpenChange(v)}>
      <DialogContent className="max-h-[92vh] max-w-3xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Import Excel — {companyName} ({formatMonthLabel(month)})
          </DialogTitle>
          <DialogDescription>
            Choose your All Payroll Format file — or a details-only file (Employee Name, NI Number,
            address, post code, account holder name ...): people already on this sheet are found by
            NI number and their details are filled in. For the full format: hours, bank holiday
            hours, comment and rate go onto this sheet; Total Hours and Amount are worked out again
            by the app. You see a preview first — nothing is saved until you press Import.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <Field label="Payroll file (.xlsx / .csv)">
            <Input
              type="file"
              accept={FILE_ACCEPT}
              onChange={(e) => onFile(e.target.files?.[0])}
              disabled={importing}
            />
          </Field>

          {reading ? (
            <p className="text-[12px] text-muted-foreground">Reading {fileName}…</p>
          ) : null}
          {error ? (
            <p className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-[12px] text-destructive">
              {error}
            </p>
          ) : null}

          {tabs.length > 1 ? (
            <Field label="Which tab of the file?">
              <Select value={tab} onValueChange={setTab}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {tabs.map((t) => (
                    <SelectItem key={t.name} value={t.name}>
                      {t.name} — {t.parse.rows.length} people
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          ) : null}

          {parse ? (
            <>
              <p className="text-[12px] text-muted-foreground">
                {parse.rows.length} people read from “{tab}”
                {parse.skippedRows > 0
                  ? ` · ${parse.skippedRows} template / empty rows ignored`
                  : ""}
                {parse.duplicates.length > 0
                  ? ` · ${parse.duplicates.length}+ repeated (${parse.duplicates.slice(0, 3).join(", ")}) — the row with pay is used`
                  : ""}
                {parse.mergedRows > 0
                  ? ` · ${parse.mergedRows} extra row${parse.mergedRows === 1 ? "" : "s"} (no name) merged into the person above`
                  : ""}
              </p>
              {parse.mismatches.length > 0 ? (
                <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-foreground">
                  The amount differs from the file’s Amount column for {parse.mismatches.length}{" "}
                  {parse.mismatches.length === 1 ? "person" : "people"} — check before importing:{" "}
                  {parse.mismatches.join(" · ")}.
                </p>
              ) : null}
              {invalidList.length > 0 ? (
                <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-foreground">
                  Some cells could not be read and were left out:{" "}
                  {invalidList.map(([k, n]) => `${k} (${n})`).join(", ")}.
                </p>
              ) : null}

              {detailsOnly ? (
                <div className="space-y-2 rounded-md border border-border p-3">
                  <p className="text-[12px] text-muted-foreground">
                    Details file: people are matched by NI number (then by a unique name). Only
                    people already on this sheet are filled; hours, rates and amounts are not
                    touched.
                  </p>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="imp-overwrite"
                      checked={overwriteDetails && canEditStaff}
                      disabled={!canEditStaff}
                      onCheckedChange={(v) => setOverwriteDetails(v === true)}
                    />
                    <Label htmlFor="imp-overwrite" className="text-[12px]">
                      Also replace details that are already saved with the file’s values (off = only
                      empty fields are filled)
                      {!canEditStaff ? " (needs Staff › Edit permission)" : ""}
                    </Label>
                  </div>
                </div>
              ) : (
                <div className="space-y-2 rounded-md border border-border p-3">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="imp-update"
                      checked={updateExisting}
                      onCheckedChange={(v) => setUpdateExisting(v === true)}
                    />
                    <Label htmlFor="imp-update" className="text-[12px]">
                      Update people who are already on this sheet (only the values the file has)
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="imp-create"
                      checked={createMissing && canCreateStaff}
                      disabled={!canCreateStaff}
                      onCheckedChange={(v) => setCreateMissing(v === true)}
                    />
                    <Label htmlFor="imp-create" className="text-[12px]">
                      Create staff records for people not found yet
                      {!canCreateStaff ? " (needs Staff › Create permission)" : ""}
                    </Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="imp-fill"
                      checked={fillDetails && canEditStaff}
                      disabled={!canEditStaff}
                      onCheckedChange={(v) => setFillDetails(v === true)}
                    />
                    <Label htmlFor="imp-fill" className="text-[12px]">
                      Fill empty personal / banking / contract fields of existing staff (never
                      overwrites)
                      {!canEditStaff ? " (needs Staff › Edit permission)" : ""}
                    </Label>
                  </div>
                </div>
              )}
            </>
          ) : null}

          {previewing && !preview ? (
            <p className="text-[12px] text-muted-foreground">Checking against your data…</p>
          ) : null}

          {preview ? (
            <div className="space-y-3">
              {detailsOnly ? (
                <div className="grid gap-2 text-[12px] sm:grid-cols-3">
                  <Stat label="People to fill" value={preview.filledStaff} />
                  <Stat label="Fields to fill" value={preview.filledFields} />
                  <Stat label="Nothing new" value={preview.unchanged} />
                </div>
              ) : null}
              <div className={detailsOnly ? "hidden" : "grid gap-2 text-[12px] sm:grid-cols-4"}>
                <Stat label="To add" value={preview.added} />
                <Stat label="To update" value={preview.updated} />
                <Stat label="New staff" value={preview.created} />
                <Stat
                  label="Staff fields filled"
                  value={preview.filledFields}
                  hint={`${preview.filledStaff} people`}
                />
              </div>
              <p className={detailsOnly ? "hidden" : "text-[12px] text-muted-foreground"}>
                Hours written: <b className="text-foreground">{num(preview.writtenHours)}</b> ·
                Amount: <b className="text-foreground">{formatMoney(preview.writtenAmount)}</b> —
                compare with “Total Working hours” / “Total Amount” at the top of your Excel file.
                {preview.unchanged > 0 ? ` ${preview.unchanged} already match.` : ""}
                {preview.skipped > 0 ? ` ${preview.skipped} left as they are.` : ""}
              </p>
              {preview.noRate > 0 ? (
                <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-foreground">
                  {preview.noRate} line{preview.noRate === 1 ? "" : "s"} will have a rate of 0 (no
                  rate in the file and no company default) — their amount will show 0 until you set
                  a rate.
                </p>
              ) : null}
              {problems.length > 0 ? (
                <p className="rounded-md border border-warning/30 bg-warning-soft px-3 py-2 text-[12px] text-foreground">
                  {problems.length} row{problems.length === 1 ? "" : "s"} will be skipped:{" "}
                  {problems
                    .slice(0, 6)
                    .map((p) => `${p.name} (${MATCH_LABEL[p.match]})`)
                    .join(", ")}
                  {problems.length > 6 ? "…" : ""}
                </p>
              ) : null}

              {detailsOnly ? (
                <div className="max-h-64 overflow-auto rounded-md border border-border">
                  <table className="w-full border-collapse text-[12px]">
                    <thead className="sticky top-0 bg-surface-muted text-left">
                      <tr className="h-8">
                        <th className="px-2 font-medium">Name</th>
                        <th className="px-2 font-medium">Staff</th>
                        <th className="px-2 text-right font-medium">Fields filled</th>
                      </tr>
                    </thead>
                    <tbody>
                      {preview.rows.map((r, i) => (
                        <tr key={`${r.name}-${i}`} className="h-8 border-t border-border">
                          <td className="px-2">{r.name}</td>
                          <td className="px-2">{MATCH_LABEL[r.match]}</td>
                          <td className="px-2 text-right">
                            {r.match === "matched" ? r.fills : "—"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              <div
                className={
                  detailsOnly ? "hidden" : "max-h-64 overflow-auto rounded-md border border-border"
                }
              >
                <table
                  className={`w-full ${previewHasDwp ? "min-w-[720px]" : "min-w-[560px]"} border-collapse text-[12px]`}
                >
                  <thead className="sticky top-0 bg-surface-muted text-left">
                    <tr className="h-8">
                      <th className="px-2 font-medium">Name</th>
                      <th className="px-2 font-medium">Staff</th>
                      <th className="px-2 font-medium">Sheet line</th>
                      <th className="px-2 text-right font-medium">
                        {previewHasDwp ? "Other site hrs" : "Units"}
                      </th>
                      {previewHasDwp ? (
                        <th className="px-2 text-right font-medium">DWP hrs</th>
                      ) : null}
                      <th className="px-2 text-right font-medium">Bank hol.</th>
                      <th className="px-2 text-right font-medium">Total</th>
                      <th className="px-2 text-right font-medium">
                        {previewHasDwp ? "Other site rate" : "Rate"}
                      </th>
                      {previewHasDwp ? (
                        <th className="px-2 text-right font-medium">DWP rate</th>
                      ) : null}
                      <th className="px-2 text-right font-medium">Amount</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.map((r, i) => (
                      <tr key={`${r.name}-${i}`} className="h-8 border-t border-border">
                        <td className="px-2">{r.name}</td>
                        <td className="px-2">{MATCH_LABEL[r.match]}</td>
                        <td className="px-2">{LINE_LABEL[r.line]}</td>
                        <td className="px-2 text-right">
                          {r.line === "none" ? "—" : num(r.unitsHours)}
                        </td>
                        {previewHasDwp ? (
                          <td className="px-2 text-right">
                            {r.line === "none" ? "—" : num(r.dwpHours)}
                          </td>
                        ) : null}
                        <td className="px-2 text-right">
                          {r.line === "none" ? "—" : num(r.bankHolidayHours)}
                        </td>
                        <td className="px-2 text-right">
                          {r.line === "none" ? "—" : num(r.totalHours)}
                        </td>
                        <td className="px-2 text-right">{r.line === "none" ? "—" : num(r.rate)}</td>
                        {previewHasDwp ? (
                          <td className="px-2 text-right">
                            {r.line === "none" ? "—" : num(r.dwpRate)}
                          </td>
                        ) : null}
                        <td className="px-2 text-right">
                          {r.line === "none" ? "—" : formatMoney(r.amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={importing}>
            Cancel
          </Button>
          <Button onClick={doImport} disabled={!preview || previewing || importing || writes === 0}>
            {importing ? "Importing…" : "Import"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Stat({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-md border border-border px-3 py-2">
      <p className="text-[11px] text-muted-foreground">{label}</p>
      <p className="text-[15px] font-semibold">{value}</p>
      {hint ? <p className="text-[11px] text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
