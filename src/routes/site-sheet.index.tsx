import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Download, Plus, Search, Trash2, Upload } from "@/lib/icons";
import { usePermissions } from "@/lib/ledger/permissions";
import { RequireView } from "@/components/app/RequireView";
import { EmptyState, Panel, PanelHeader, TableWrap } from "@/components/app/Panel";
import { ExportMenu } from "@/components/app/ExportMenu";
import { FilterBar } from "@/components/app/FilterBar";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import { SummaryCard } from "@/components/app/SummaryCard";
import { Button } from "@/components/ui/button";
import { IconAction } from "@/components/ui/icon-action";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatMoney } from "@/lib/ledger/calc";
import { useLedger } from "@/lib/ledger/store";
import { buildDerivedSiteRows, type DerivedSiteRow } from "@/lib/siteSheet/fromLedger";
import { unwrap } from "@/lib/unwrap";
import { errorMessage } from "@/lib/payroll/queries";
import {
  addSiteRow,
  deleteSiteRow,
  importSiteRows,
  listSiteRows,
  updateSiteRow,
} from "@/lib/actions/siteSheet";
import {
  SITE_SHEET_VAT_RATE,
  calcAmounts,
  exportSiteSheet,
  parseSiteSheetFile,
  round2,
  totalsOf,
  type SiteSheetParse,
  type SiteSheetRow,
} from "@/lib/siteSheet/excel";

export const Route = createFileRoute("/site-sheet/")({
  head: () => ({
    meta: [
      { title: "Site Sheet — LedgerFlow" },
      {
        name: "description",
        content:
          "One editable sheet of site-wise hours, rate, VAT and invoice numbers with Excel import and export.",
      },
    ],
  }),
  component: SiteSheetPage,
});

const KEY = ["siteSheet"] as const;
const CHUNK = 500;

function SiteSheetPage() {
  return (
    <RequireView module="siteSheet">
      <SiteSheetContent />
    </RequireView>
  );
}

type EditableField =
  "siteName" | "hours" | "rate" | "amountExVat" | "vatAmount" | "amountIncVat" | "invoiceNumber";

/** What changes when one cell is edited (money cells keep each other in step). */
function patchFor(
  row: SiteSheetRow,
  field: EditableField,
  raw: string,
): Record<string, unknown> | null {
  const text = raw.trim();
  const num = (): number | null => {
    if (text === "") return null;
    const n = Number(text.replace(/[£,\s]/g, ""));
    return Number.isFinite(n) ? round2(n) : NaN;
  };
  if (field === "siteName" || field === "invoiceNumber") {
    return text === (row[field] ?? "") ? null : { [field]: text };
  }
  const n = num();
  if (n !== null && Number.isNaN(n)) return null;
  switch (field) {
    case "hours":
    case "rate": {
      const hours = field === "hours" ? n : (row.hours ?? null);
      const rate = field === "rate" ? n : (row.rate ?? null);
      return { hours, rate, ...calcAmounts(hours, rate) };
    }
    case "amountExVat": {
      const ex = n ?? 0;
      const vat = round2((ex * SITE_SHEET_VAT_RATE) / 100);
      return { amountExVat: ex, vatAmount: vat, amountIncVat: round2(ex + vat) };
    }
    case "vatAmount": {
      const vat = n ?? 0;
      return { vatAmount: vat, amountIncVat: round2(row.amountExVat + vat) };
    }
    case "amountIncVat":
      return { amountIncVat: n ?? 0 };
  }
}

const same = (row: SiteSheetRow, patch: Record<string, unknown>) =>
  Object.entries(patch).every(
    ([k, v]) => ((row as unknown as Record<string, unknown>)[k] ?? null) === v,
  );

function EditCell({
  row,
  field,
  align = "left",
  disabled,
  onSave,
}: {
  row: SiteSheetRow;
  field: EditableField;
  align?: "left" | "right";
  disabled: boolean;
  onSave: (row: SiteSheetRow, field: EditableField, value: string) => void;
}) {
  const current = row[field];
  const shown = current === undefined || current === null ? "" : String(current);
  const [draft, setDraft] = useState<string | null>(null);
  const isNumber = field !== "siteName" && field !== "invoiceNumber";
  return (
    <input
      value={draft ?? (isNumber && shown !== "" ? Number(shown).toFixed(2) : shown)}
      disabled={disabled}
      inputMode={isNumber ? "decimal" : "text"}
      aria-label={field}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== null) onSave(row, field, draft);
        setDraft(null);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setDraft(null);
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={`h-8 w-full min-w-0 rounded-sm border border-transparent bg-transparent px-2 text-[12px] text-foreground hover:border-border focus:border-ring focus:bg-surface focus:outline-hidden disabled:cursor-default ${
        align === "right" ? "num text-right" : ""
      }`}
    />
  );
}

function DerivedRow({ row, showDelete }: { row: DerivedSiteRow; showDelete: boolean }) {
  const credit = row.source === "credit-note";
  const money = (n: number) => (
    <span className={n < 0 ? "text-destructive" : undefined}>{formatMoney(n)}</span>
  );
  return (
    <TR>
      <TD className="min-w-64">
        <div className="flex items-start gap-2">
          <span
            className={`mt-0.5 shrink-0 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${
              credit
                ? "border-warning/25 bg-warning-soft text-warning"
                : "border-info/25 bg-info-soft text-info"
            }`}
          >
            {credit ? "Credit note" : "Invoice"}
          </span>
          <span className="text-[13px]">{row.siteName || "—"}</span>
        </div>
      </TD>
      <TD mono align="right">
        {row.hours != null ? row.hours.toFixed(2) : ""}
      </TD>
      <TD mono align="right">
        {row.rate != null ? formatMoney(row.rate) : ""}
      </TD>
      <TD mono align="right">
        {money(row.amountExVat)}
      </TD>
      <TD mono align="right">
        {money(row.vatAmount)}
      </TD>
      <TD mono align="right">
        {money(row.amountIncVat)}
      </TD>
      <TD className="min-w-36 text-[13px]">{row.invoiceNumber}</TD>
      {showDelete ? <TD /> : null}
    </TR>
  );
}

function SiteSheetContent() {
  const { can } = usePermissions();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [clientId, setClientId] = useState("all");
  const [toDelete, setToDelete] = useState<SiteSheetRow | null>(null);
  const [parsed, setParsed] = useState<SiteSheetParse | null>(null);
  const [busy, setBusy] = useState(false);

  const { data, isLoading, error } = useQuery({
    queryKey: KEY,
    queryFn: () => unwrap(listSiteRows()) as Promise<SiteSheetRow[]>,
  });
  const manual = useMemo(() => data ?? [], [data]);

  // Rows that come straight from invoices and credit notes (read-only, never saved here).
  const { data: ledger, invoiceViews } = useLedger();
  const derived = useMemo(
    () =>
      buildDerivedSiteRows({
        invoiceViews,
        creditNotes: ledger.creditNotes,
        clients: ledger.clients,
        existingNumbers: manual.map((r) => r.invoiceNumber),
      }),
    [invoiceViews, ledger.creditNotes, ledger.clients, manual],
  );
  const all = useMemo<(SiteSheetRow | DerivedSiteRow)[]>(
    () => [...manual, ...derived],
    [manual, derived],
  );

  // Which client each invoice / credit note number belongs to. Typed or imported rows are
  // linked to a client through their invoice number; rows with no matching invoice have no client.
  const clientByNumber = useMemo(() => {
    const map = new Map<string, string>();
    for (const v of invoiceViews) map.set(v.number.trim().toLowerCase(), v.clientId);
    for (const n of ledger.creditNotes) map.set(n.number.trim().toLowerCase(), n.clientId);
    return map;
  }, [invoiceViews, ledger.creditNotes]);
  const clientOf = (r: SiteSheetRow) => clientByNumber.get(r.invoiceNumber.trim().toLowerCase());

  // Only clients that have at least one row in the sheet are offered.
  const clientOptions = useMemo(() => {
    const ids = new Set<string>();
    for (const r of all) {
      const id = clientByNumber.get(r.invoiceNumber.trim().toLowerCase());
      if (id) ids.add(id);
    }
    return ledger.clients
      .filter((c) => ids.has(c.id))
      .sort((a, b) => (a.company || a.name).localeCompare(b.company || b.name));
  }, [all, clientByNumber, ledger.clients]);

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter((r) => {
      if (clientId !== "all" && clientOf(r) !== clientId) return false;
      return q ? `${r.siteName} ${r.invoiceNumber}`.toLowerCase().includes(q) : true;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- clientOf only reads clientByNumber
  }, [all, query, clientId, clientByNumber]);
  const filtered = Boolean(query) || clientId !== "all";
  const totals = useMemo(() => totalsOf(rows), [rows]);

  const canEdit = can("siteSheet", "edit");
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });

  async function saveCell(row: SiteSheetRow, field: EditableField, value: string) {
    const patch = patchFor(row, field, value);
    if (!patch || same(row, patch)) return;
    // Show the change straight away; the server confirms (or we roll back).
    const before = qc.getQueryData<SiteSheetRow[]>(KEY);
    qc.setQueryData<SiteSheetRow[]>(KEY, (old) =>
      (old ?? []).map((r) => {
        if (r.id !== row.id) return r;
        const next = { ...r, ...patch } as SiteSheetRow & {
          hours?: number | null;
          rate?: number | null;
        };
        if (next.hours === null) delete next.hours;
        if (next.rate === null) delete next.rate;
        return next as SiteSheetRow;
      }),
    );
    try {
      await unwrap(updateSiteRow({ data: { id: row.id, patch } as never }));
    } catch (err) {
      qc.setQueryData(KEY, before);
      toast.error(errorMessage(err, "Could not save that change."));
    }
  }

  async function addRow() {
    try {
      await unwrap(addSiteRow({ data: {} as never }));
      await refresh();
    } catch (err) {
      toast.error(errorMessage(err, "Could not add a row."));
    }
  }

  async function removeRow(row: SiteSheetRow) {
    try {
      await unwrap(deleteSiteRow({ data: { id: row.id } }));
      await refresh();
      toast.success("Row deleted.");
    } catch (err) {
      toast.error(errorMessage(err, "Could not delete the row."));
    }
  }

  async function onFile(file: File | undefined) {
    if (!file) return;
    try {
      const result = await parseSiteSheetFile(file);
      if (result.rows.length === 0) {
        toast.error("No data rows found under the header.");
        return;
      }
      setParsed(result);
    } catch (err) {
      toast.error(errorMessage(err, "Could not read that file."));
    } finally {
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function confirmImport() {
    if (!parsed) return;
    setBusy(true);
    try {
      for (let i = 0; i < parsed.rows.length; i += CHUNK) {
        await unwrap(importSiteRows({ data: { rows: parsed.rows.slice(i, i + CHUNK) } as never }));
      }
      await refresh();
      toast.success(`${parsed.rows.length} rows imported.`);
      setParsed(null);
    } catch (err) {
      await refresh();
      toast.error(errorMessage(err, "Import failed. Check the sheet and try again."));
    } finally {
      setBusy(false);
    }
  }

  const importTotals = parsed
    ? totalsOf(parsed.rows.map((r) => ({ ...r, hours: r.hours ?? 0 })))
    : null;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard
          label="Total hours"
          value={totals.hours.toLocaleString("en-GB", { minimumFractionDigits: 2 })}
          sublabel={filtered ? "Filtered view" : "All rows"}
        />
        <SummaryCard label="Ex VAT" value={formatMoney(totals.amountExVat)} />
        <SummaryCard label="VAT" value={formatMoney(totals.vatAmount)} tone="warning" />
        <SummaryCard label="Inc VAT" value={formatMoney(totals.amountIncVat)} tone="danger" />
      </div>

      <Panel>
        <PanelHeader
          title="Site Sheet"
          description={`${rows.length} of ${all.length} rows${derived.length ? ` · ${derived.length} from invoices & credit notes` : ""}`}
          actions={
            <>
              <ExportMenu
                items={[
                  {
                    label: "Export Excel",
                    onSelect: () => void exportSiteSheet(rows),
                    disabled: all.length === 0,
                  },
                ]}
              />
              {can("siteSheet", "create") ? (
                <>
                  <Button variant="outline" size="sm" onClick={() => fileRef.current?.click()}>
                    <Upload className="size-4" /> Import Excel
                  </Button>
                  <Button size="sm" onClick={() => void addRow()}>
                    <Plus className="size-4" /> Add row
                  </Button>
                </>
              ) : null}
            </>
          }
        />
        <input
          ref={fileRef}
          type="file"
          accept=".xlsx"
          className="hidden"
          onChange={(e) => void onFile(e.target.files?.[0])}
        />

        <FilterBar>
          <div className="relative w-full sm:w-72">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search site name or invoice number…"
              className="h-8 pl-8 text-[13px]"
            />
          </div>
          <Select value={clientId} onValueChange={setClientId}>
            <SelectTrigger className="h-8 w-48 text-[13px]" aria-label="Filter by client">
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value="all">All clients</SelectItem>
              {clientOptions.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.company ? `${c.company} · ${c.name}` : c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {filtered ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => {
                setQuery("");
                setClientId("all");
              }}
            >
              Clear
            </Button>
          ) : null}
        </FilterBar>

        {error ? (
          <EmptyState
            title="Could not load the sheet"
            description={errorMessage(error, "Please refresh and try again.")}
          />
        ) : isLoading ? (
          <EmptyState title="Loading…" />
        ) : rows.length === 0 ? (
          <EmptyState
            title={filtered ? "No rows match this view" : "The sheet is empty"}
            description={
              filtered
                ? "Adjust the search or client to see other rows."
                : "Add a row by hand, or import an Excel sheet with the columns Site Name, Hours, Rate / hr, Ex VAT, VAT, Inc VAT, Invoice Number."
            }
          />
        ) : (
          <TableWrap>
            <Table className="min-w-[980px]">
              <THead>
                <TR>
                  <TH>Site Name</TH>
                  <TH align="right">Hours</TH>
                  <TH align="right">Rate / hr</TH>
                  <TH align="right">Ex VAT (£)</TH>
                  <TH align="right">VAT (£)</TH>
                  <TH align="right">Inc VAT (£)</TH>
                  <TH>Invoice Number</TH>
                  {can("siteSheet", "delete") ? <TH align="right">Delete</TH> : null}
                </TR>
              </THead>
              <TBody>
                {rows.map((r) =>
                  "source" in r ? (
                    <DerivedRow key={r.id} row={r} showDelete={can("siteSheet", "delete")} />
                  ) : (
                    <TR key={r.id}>
                      <TD className="min-w-64 !p-1">
                        <EditCell row={r} field="siteName" disabled={!canEdit} onSave={saveCell} />
                      </TD>
                      <TD className="!p-1">
                        <EditCell
                          row={r}
                          field="hours"
                          align="right"
                          disabled={!canEdit}
                          onSave={saveCell}
                        />
                      </TD>
                      <TD className="!p-1">
                        <EditCell
                          row={r}
                          field="rate"
                          align="right"
                          disabled={!canEdit}
                          onSave={saveCell}
                        />
                      </TD>
                      <TD className="!p-1">
                        <EditCell
                          row={r}
                          field="amountExVat"
                          align="right"
                          disabled={!canEdit}
                          onSave={saveCell}
                        />
                      </TD>
                      <TD className="!p-1">
                        <EditCell
                          row={r}
                          field="vatAmount"
                          align="right"
                          disabled={!canEdit}
                          onSave={saveCell}
                        />
                      </TD>
                      <TD className="!p-1">
                        <EditCell
                          row={r}
                          field="amountIncVat"
                          align="right"
                          disabled={!canEdit}
                          onSave={saveCell}
                        />
                      </TD>
                      <TD className="min-w-36 !p-1">
                        <EditCell
                          row={r}
                          field="invoiceNumber"
                          disabled={!canEdit}
                          onSave={saveCell}
                        />
                      </TD>
                      {can("siteSheet", "delete") ? (
                        <TD align="right">
                          <IconAction
                            tone="danger"
                            icon={Trash2}
                            label="Delete row"
                            onClick={() => setToDelete(r)}
                          />
                        </TD>
                      ) : null}
                    </TR>
                  ),
                )}
                <TR className="bg-surface-muted font-semibold hover:bg-surface-muted">
                  <TD>Total</TD>
                  <TD mono align="right">
                    {totals.hours.toFixed(2)}
                  </TD>
                  <TD />
                  <TD mono align="right">
                    {formatMoney(totals.amountExVat)}
                  </TD>
                  <TD mono align="right">
                    {formatMoney(totals.vatAmount)}
                  </TD>
                  <TD mono align="right">
                    {formatMoney(totals.amountIncVat)}
                  </TD>
                  <TD />
                  {can("siteSheet", "delete") ? <TD /> : null}
                </TR>
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onOpenChange={(v) => !v && setToDelete(null)}
        title="Delete this row?"
        description={
          toDelete
            ? `“${toDelete.siteName || "(no site)"}” will be permanently removed from the sheet.`
            : ""
        }
        confirmLabel="Delete"
        onConfirm={() => {
          if (toDelete) void removeRow(toDelete);
          setToDelete(null);
        }}
      />

      <Dialog open={Boolean(parsed)} onOpenChange={(v) => !v && !busy && setParsed(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Import from Excel</DialogTitle>
            <DialogDescription>
              {parsed
                ? `${parsed.rows.length} rows found. They will be added below the rows already in the sheet; nothing existing is changed or removed.`
                : ""}
            </DialogDescription>
          </DialogHeader>
          {parsed && importTotals ? (
            <div className="space-y-1 text-[13px]">
              <p>
                Hours: <span className="num font-medium">{importTotals.hours.toFixed(2)}</span>
              </p>
              <p>
                Ex VAT:{" "}
                <span className="num font-medium">{formatMoney(importTotals.amountExVat)}</span>
              </p>
              <p>
                VAT: <span className="num font-medium">{formatMoney(importTotals.vatAmount)}</span>
              </p>
              <p>
                Inc VAT:{" "}
                <span className="num font-medium">{formatMoney(importTotals.amountIncVat)}</span>
              </p>
              {parsed.skipped ? (
                <p className="text-muted-foreground">
                  {parsed.skipped} total row(s) in the file were skipped.
                </p>
              ) : null}
            </div>
          ) : null}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setParsed(null)}>
              Cancel
            </Button>
            <Button disabled={busy} onClick={() => void confirmImport()}>
              {busy ? "Importing…" : "Import rows"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
