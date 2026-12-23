import { createFileRoute } from "@tanstack/react-router";
import { useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Search } from "@/lib/icons";
import { usePermissions } from "@/lib/ledger/permissions";
import { RequireView } from "@/components/app/RequireView";
import { EmptyState, Panel, PanelHeader, TableWrap } from "@/components/app/Panel";
import { ExportMenu } from "@/components/app/ExportMenu";
import { FilterBar } from "@/components/app/FilterBar";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { SummaryCard } from "@/components/app/SummaryCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { unwrap } from "@/lib/unwrap";
import { errorMessage } from "@/lib/payroll/queries";
import {
  getHolidaySheet,
  setHolidayBalance,
  setHolidayPaid,
  setHolidayRate,
  setHolidaySettled,
} from "@/lib/actions/holidaySheet";
import { exportHolidayWorkbook } from "@/lib/holiday/excel";
import {
  financialYearMonths,
  financialYearOf,
  monthLong,
  monthShort,
  round2,
  totalsOf,
  yearLabel,
  type HolidayRow,
  type HolidaySheetData,
} from "@/lib/holiday/sheet";

export const Route = createFileRoute("/holiday-sheet/")({
  head: () => ({
    meta: [
      { title: "Holiday Sheet — LedgerFlow" },
      {
        name: "description",
        content:
          "Holiday hours paid and pending balance per guard, filled from the payroll sheets, with Excel export.",
      },
    ],
  }),
  component: HolidaySheetPage,
});

function HolidaySheetPage() {
  return (
    <RequireView module="payroll">
      <HolidaySheetContent />
    </RequireView>
  );
}

const hours = (n: number) => n.toLocaleString("en-GB", { minimumFractionDigits: 2 });
const joinText = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  // Older imports stored the date as typed: show it as the Payroll page does.
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
};

const STATUS_STYLE: Record<string, string> = {
  Active: "border-success/25 bg-success-soft text-success",
  P45: "border-warning/25 bg-warning-soft text-warning",
  "Need P45": "border-info/25 bg-info-soft text-info",
  Terminated: "border-destructive/25 bg-danger-soft text-destructive",
};
const STATE_STYLE: Record<string, string> = {
  Paid: "border-success/25 bg-success-soft text-success",
  Pending: "border-warning/25 bg-warning-soft text-warning",
  Overpaid: "border-destructive/25 bg-danger-soft text-destructive",
  "No holiday": "border-border bg-surface-muted text-muted-foreground",
};
const Pill = ({ text, styles }: { text: string; styles: Record<string, string> }) => (
  <span
    className={`rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${styles[text] ?? styles["No holiday"] ?? ""}`}
  >
    {text}
  </span>
);

/** One hand-entered hours cell (balance or paid): saves on blur / Enter, empty clears it. */
function HoursCell({
  value,
  disabled,
  onSave,
  label = "Balance hours",
  title,
  manual,
  boxed,
}: {
  label?: string;
  title?: string | undefined;
  manual?: boolean | undefined;
  /** Always show the box, so the cell is clearly editable. */
  boxed?: boolean;
  value: number | undefined;
  disabled: boolean;
  onSave: (value: number | null) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const shown = value === undefined ? "" : String(value);
  const commit = () => {
    if (draft === null) return;
    const text = draft.trim();
    setDraft(null);
    if (text === "") {
      if (value !== undefined) onSave(null);
      return;
    }
    const n = Number(text.replace(/,/g, ""));
    if (!Number.isFinite(n)) {
      toast.error("Enter a number.");
      return;
    }
    if (round2(n) !== value) onSave(round2(n));
  };
  return (
    <input
      value={draft ?? shown}
      disabled={disabled}
      inputMode="decimal"
      aria-label={label}
      title={title}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        if (e.key === "Escape") {
          setDraft(null);
          (e.target as HTMLInputElement).blur();
        }
      }}
      className={`num h-8 w-20 min-w-0 rounded-sm border px-2 text-right text-[12px] text-foreground hover:border-border focus:border-ring focus:bg-surface focus:outline-hidden disabled:cursor-default ${boxed && !disabled ? "border-border" : "border-transparent"} ${manual ? "bg-info-soft" : "bg-transparent"}`}
    />
  );
}

function HolidaySheetContent() {
  const { can } = usePermissions();
  const qc = useQueryClient();
  const thisYear = financialYearOf(new Date());
  const [year, setYear] = useState(thisYear);
  const [tab, setTab] = useState<"entry" | "paid">("entry");
  const [query, setQuery] = useState("");
  /** "all" or one payroll company id */
  const [companyId, setCompanyId] = useState("all");
  const [showAll, setShowAll] = useState(false);
  /** "all" = every month of the year, otherwise one month (yyyy-mm) */
  const [month, setMonth] = useState("all");
  /** "all", "inactive" (everything except Active) or one guard status */
  const [status, setStatus] = useState("all");
  /** "all" or one holiday status (Paid / Pending / Overpaid / No holiday) */
  const [holidayState, setHolidayState] = useState("all");
  const canEdit = can("payroll", "edit");

  const company = companyId === "all" ? undefined : companyId;
  const key = ["holidaySheet", year, companyId] as const;
  const q = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(getHolidaySheet({ data: company ? { year, companyId: company } : { year } })),
    // Keeps the table (and the company list) on screen while another company loads.
    placeholderData: (previous) => previous,
  });
  const data: HolidaySheetData = q.data ?? { year, months: [], companies: [], rows: [] };
  const companyName = data.companies.find((c) => c.id === companyId)?.name ?? "";
  const yearMonths = useMemo(() => financialYearMonths(year), [year]);
  const shownMonths = useMemo(
    () => (month === "all" ? data.months : data.months.filter((m) => m === month)),
    [data.months, month],
  );

  const hasData = (r: HolidayRow) =>
    Object.keys(r.paid).length > 0 || Object.keys(r.balances).length > 0 || r.uniformMonth !== "";
  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return data.rows.filter((r) => {
      if (status === "inactive" ? r.status === "Active" : status !== "all" && r.status !== status)
        return false;
      if (holidayState !== "all" && totalsOf(r, yearMonths).state !== holidayState) return false;
      if (!showAll && !hasData(r)) return false;
      if (
        month !== "all" &&
        !showAll &&
        r.paid[month] === undefined &&
        r.balances[month] === undefined &&
        r.uniformMonth !== month
      )
        return false;
      if (!needle) return true;
      return (
        r.name.toLowerCase().includes(needle) ||
        r.ni.toLowerCase().replace(/\s/g, "").includes(needle.replace(/\s/g, ""))
      );
    });
  }, [data.rows, query, showAll, month, status, holidayState, yearMonths]);

  const summary = useMemo(() => {
    let taken = 0;
    let pending = 0;
    let amount = 0;
    for (const r of rows) {
      const t = totalsOf(r, shownMonths, yearMonths);
      taken += t.taken;
      pending += Math.max(0, t.pending);
      amount += t.paidAmount;
    }
    return { taken: round2(taken), pending: round2(pending), amount: round2(amount) };
  }, [rows, shownMonths, yearMonths]);

  async function saveBalance(row: HolidayRow, month: string, value: number | null) {
    const before = qc.getQueryData<HolidaySheetData>(key);
    qc.setQueryData<HolidaySheetData>(key, (old) =>
      old
        ? {
            ...old,
            rows: old.rows.map((r) => {
              if (r.staffId !== row.staffId) return r;
              const balances = { ...r.balances };
              if (value === null) delete balances[month];
              else balances[month] = value;
              return { ...r, balances };
            }),
          }
        : old,
    );
    try {
      await unwrap(setHolidayBalance({ data: { staffId: row.staffId, month, hours: value } }));
      void qc.invalidateQueries({ queryKey: ["holidaySheet"] });
    } catch (err) {
      qc.setQueryData(key, before);
      toast.error(errorMessage(err, "Could not save that balance."));
    }
  }

  async function savePaid(row: HolidayRow, month: string, value: number | null) {
    try {
      await unwrap(
        setHolidayPaid({
          data: { staffId: row.staffId, companyId: row.entryCompanyId, month, hours: value },
        }),
      );
    } catch (err) {
      toast.error(errorMessage(err, "Could not save the paid hours."));
    }
    // Reload: clearing a cell brings the payroll figure back.
    await qc.invalidateQueries({ queryKey: ["holidaySheet"] });
  }

  async function saveRate(row: HolidayRow, value: number | null) {
    try {
      await unwrap(setHolidayRate({ data: { staffId: row.staffId, rate: value } }));
    } catch (err) {
      toast.error(errorMessage(err, "Could not save the rate."));
    }
    await qc.invalidateQueries({ queryKey: ["holidaySheet"] });
  }

  async function saveSettled(row: HolidayRow, settled: boolean) {
    try {
      await unwrap(setHolidaySettled({ data: { staffId: row.staffId, year, settled } }));
      toast.success(settled ? `${row.name} marked as paid.` : `Paid mark removed for ${row.name}.`);
    } catch (err) {
      toast.error(errorMessage(err, "Could not save. Has holiday-settled-migration.sql been run?"));
    }
    await qc.invalidateQueries({ queryKey: ["holidaySheet"] });
  }

  const years = [thisYear + 1, thisYear, thisYear - 1, thisYear - 2];
  const head = (
    <>
      <TH>Guard Name</TH>
      <TH>Company</TH>
      <TH>Status</TH>
      <TH>NI Number</TH>
      <TH>Join Date</TH>
    </>
  );

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <SummaryCard
          label="Holiday hours paid"
          value={hours(summary.taken)}
          sublabel={yearLabel(year)}
        />
        <SummaryCard label="Pending hours" value={hours(summary.pending)} tone="warning" />
        <SummaryCard
          label="Holiday paid (£)"
          value={`£${summary.amount.toLocaleString("en-GB", { minimumFractionDigits: 2 })}`}
          tone="danger"
        />
      </div>

      <Panel>
        <PanelHeader
          title="Holiday Sheet"
          description="Uniform month and holiday hours paid fill in from the payroll sheets. Balances are typed by hand; a paid figure typed by hand (shaded) replaces the payroll one — clear the cell to go back."
          actions={
            <>
              <ExportMenu
                items={[
                  {
                    label: "Export Excel",
                    onSelect: () =>
                      void exportHolidayWorkbook(
                        { ...data, months: shownMonths, rows },
                        companyName,
                        yearMonths,
                      ),
                    disabled: rows.length === 0,
                  },
                ]}
              />
            </>
          }
        />
        <FilterBar>
          <div className="flex gap-1">
            <Button
              size="sm"
              variant={tab === "entry" ? "default" : "outline"}
              onClick={() => setTab("entry")}
            >
              Holiday Sheet entry
            </Button>
            <Button
              size="sm"
              variant={tab === "paid" ? "default" : "outline"}
              onClick={() => setTab("paid")}
            >
              Holiday Paid Sheet
            </Button>
          </div>
          <Select value={companyId} onValueChange={setCompanyId}>
            <SelectTrigger className="h-8 w-52 text-[13px]" aria-label="Filter by company">
              <SelectValue placeholder="Company" />
            </SelectTrigger>
            <SelectContent className="max-h-64">
              <SelectItem value="all">All companies</SelectItem>
              {data.companies.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select
            value={String(year)}
            onValueChange={(v) => {
              setYear(Number(v));
              setMonth("all");
            }}
          >
            <SelectTrigger className="h-8 w-44 text-[13px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {years.map((y) => (
                <SelectItem key={y} value={String(y)}>
                  {yearLabel(y)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={month} onValueChange={setMonth}>
            <SelectTrigger className="h-8 w-36 text-[13px]" aria-label="Filter by month">
              <SelectValue placeholder="Month" />
            </SelectTrigger>
            <SelectContent className="max-h-64">
              <SelectItem value="all">All months</SelectItem>
              {yearMonths.map((m) => (
                <SelectItem key={m} value={m}>
                  {monthShort(m)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={status} onValueChange={setStatus}>
            <SelectTrigger className="h-8 w-36 text-[13px]" aria-label="Filter by status">
              <SelectValue placeholder="Status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All statuses</SelectItem>
              <SelectItem value="Active">Active</SelectItem>
              <SelectItem value="inactive">Not active (all)</SelectItem>
              <SelectItem value="P45">P45</SelectItem>
              <SelectItem value="Need P45">Need P45</SelectItem>
              <SelectItem value="Terminated">Terminated</SelectItem>
            </SelectContent>
          </Select>
          <Select value={holidayState} onValueChange={setHolidayState}>
            <SelectTrigger className="h-8 w-44 text-[13px]" aria-label="Filter by holiday status">
              <SelectValue placeholder="Holiday status" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All holiday statuses</SelectItem>
              {Object.keys(STATE_STYLE).map((s) => (
                <SelectItem key={s} value={s}>
                  {s}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name or NI number…"
              className="h-8 pl-8 text-[13px]"
            />
          </div>
          <label className="flex items-center gap-2 text-[12px] text-muted-foreground">
            <input
              type="checkbox"
              checked={showAll}
              onChange={(e) => setShowAll(e.target.checked)}
            />
            Show all guards
          </label>
        </FilterBar>

        {q.isLoading ? (
          <p className="px-4 py-8 text-sm text-muted-foreground">Loading…</p>
        ) : q.isError ? (
          <p className="px-4 py-8 text-sm text-destructive">
            {errorMessage(q.error, "Could not load the Holiday Sheet.")}
          </p>
        ) : rows.length === 0 ? (
          <EmptyState
            title="No guards to show"
            description='Guards appear here once they have holiday hours, a balance or a uniform payment. Tick "Show all guards" to see everyone.'
          />
        ) : (
          <TableWrap>
            <Table className="min-w-[1560px]">
              <THead>
                <TR>
                  {head}
                  {tab === "entry" ? <TH>Uniform Paid Month</TH> : null}
                  <TH align="right">Hourly Rate</TH>
                  {shownMonths.map((m) => (
                    <TH key={m} align="right">
                      {monthShort(m)}
                    </TH>
                  ))}
                  {tab === "entry" ? (
                    <>
                      <TH align="right">Latest Balance (Pending)</TH>
                      <TH>Last Entry Month</TH>
                      <TH>Holiday Status</TH>
                    </>
                  ) : (
                    <>
                      <TH align="right">Total (Paid + Balance)</TH>
                      <TH align="right">Taken</TH>
                      <TH align="right">Pending</TH>
                      <TH align="right">Holiday Paid</TH>
                      <TH>Holiday Status</TH>
                    </>
                  )}
                </TR>
              </THead>
              <TBody>
                {rows.map((r) => {
                  const t = totalsOf(r, shownMonths, yearMonths);
                  return (
                    <TR key={r.staffId}>
                      <TD className="font-medium">{r.name}</TD>
                      <TD>{r.companies.join(", ") || "—"}</TD>
                      <TD>
                        <Pill text={r.status} styles={STATUS_STYLE} />
                      </TD>
                      <TD mono>{r.ni}</TD>
                      <TD>{joinText(r.joinDate)}</TD>
                      {tab === "entry" ? <TD>{monthLong(r.uniformMonth)}</TD> : null}
                      <TD mono align="right">
                        <HoursCell
                          value={r.rate || undefined}
                          label={`Hourly rate, ${r.name}`}
                          manual={r.manualRate}
                          boxed
                          disabled={!canEdit}
                          onSave={(v) => void saveRate(r, v)}
                        />
                      </TD>
                      {shownMonths.map((m) =>
                        tab === "entry" ? (
                          <TD key={m} align="right" className="px-1">
                            <HoursCell
                              value={r.balances[m]}
                              disabled={!canEdit}
                              onSave={(v) => void saveBalance(r, m, v)}
                            />
                          </TD>
                        ) : (
                          <TD key={m} align="right" className="px-1">
                            <HoursCell
                              value={r.paid[m]}
                              label={`Paid hours, ${r.name}, ${monthShort(m)}`}
                              manual={r.manualPaid[m]}
                              title={
                                r.entryCompanyId
                                  ? undefined
                                  : "In more than one company: select a company above to enter."
                              }
                              // Not while another company's rows are still on screen.
                              disabled={!canEdit || !r.entryCompanyId || q.isPlaceholderData}
                              onSave={(v) => void savePaid(r, m, v)}
                            />
                          </TD>
                        ),
                      )}
                      {tab === "entry" ? (
                        <>
                          <TD mono align="right">
                            {t.lastEntryMonth ? hours(t.pending) : ""}
                          </TD>
                          <TD>{t.lastEntryMonth ? monthShort(t.lastEntryMonth) : ""}</TD>
                        </>
                      ) : (
                        <>
                          <TD mono align="right">
                            {hours(t.total)}
                          </TD>
                          <TD mono align="right">
                            {hours(t.taken)}
                          </TD>
                          <TD mono align="right">
                            {hours(t.pending)}
                          </TD>
                          <TD mono align="right">
                            £{hours(t.paidAmount)}
                          </TD>
                        </>
                      )}
                      <TD>
                        <div className="flex items-center gap-2 whitespace-nowrap">
                          <Pill text={t.state} styles={STATE_STYLE} />
                          {canEdit &&
                          (r.settled || t.state !== "Paid") &&
                          t.state !== "No holiday" ? (
                            <Button
                              size="sm"
                              variant="outline"
                              className="h-6 px-2 text-[11px]"
                              onClick={() => void saveSettled(r, !r.settled)}
                            >
                              {r.settled ? "Undo" : "Mark paid"}
                            </Button>
                          ) : null}
                        </div>
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>
    </div>
  );
}
