import { useMemo } from "react";
import { Banknote, ClipboardList, Clock, FileSpreadsheet, Users } from "@/lib/icons";
import { SummaryCard } from "@/components/app/SummaryCard";
import { EmptyState, Panel, PanelHeader, TableWrap } from "@/components/app/Panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { Pill, type Tone } from "@/components/app/timesheets/badges";
import { ChangeBadge, StatsTrendChart } from "@/components/app/companyStats/StatsTrendChart";
import { formatMoney } from "@/lib/ledger/calc";
import type { CompanyStatsResult, PayrollMonth } from "@/lib/companyStats/data";
import {
  countText,
  hoursText,
  isQuietPayrollMonth,
  latestActive,
  monthLabel,
  pctChange,
  statusLabel,
  sumPayroll,
} from "@/lib/companyStats/format";
import { cn } from "@/lib/utils";

export type PayrollResult = Extract<CompanyStatsResult, { kind: "payroll" }>;

const QUIET = "text-muted-foreground";

const STATUS_TONE: Record<string, Tone> = {
  draft: "warn",
  reviewed: "warn",
  verified: "good",
  closed: "good",
};
const statusTone = (s: string | null): Tone =>
  s ? (STATUS_TONE[s.toLowerCase()] ?? "mute") : "mute";

interface Props {
  data: PayrollResult;
  /** Name of the selected payroll company, or null for "All companies". */
  companyName: string | null;
  companyId: string | null;
  onPickCompany: (companyId: string | null) => void;
}

export function PayrollStatsView({ data, companyName, companyId, onPickCompany }: Props) {
  const { months, allTime, companies } = data;
  const period = useMemo(() => sumPayroll(months), [months]);
  const latest = useMemo(() => latestActive(months, isQuietPayrollMonth), [months]);

  const rows = useMemo(
    () => months.map((m, i) => ({ m, prev: i > 0 ? months[i - 1]! : null })).reverse(),
    [months],
  );

  if (allTime.sheetCount === 0) {
    return (
      <Panel>
        <EmptyState
          title="No payroll sheets yet"
          description={
            companyName
              ? `${companyName} has no payroll sheets for this selection.`
              : "There are no payroll sheets for this selection."
          }
        />
      </Panel>
    );
  }

  const maxHours = Math.max(0, ...companies.map((c) => c.hours));

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        <SummaryCard
          label="Hours"
          value={`${hoursText(period.hours)} h`}
          sublabel={`All time ${hoursText(allTime.hours)} h`}
          icon={Clock}
          tone="default"
        />
        <SummaryCard
          label="Amount"
          value={formatMoney(period.amount)}
          sublabel={`All time ${formatMoney(allTime.amount)}`}
          icon={Banknote}
          tone="success"
        />
        <SummaryCard
          label="Staff"
          value={countText(period.staffCount)}
          sublabel={`Busiest month · ${countText(allTime.staffCount)} all time`}
          icon={Users}
          tone="default"
          title="Most people paid in a single month of this period"
        />
        <SummaryCard
          label="Sheets"
          value={countText(period.sheetCount)}
          sublabel={`${latest ? `Latest ${statusLabel(latest.status)}` : "No sheet"} · ${countText(allTime.sheetCount)} all time`}
          icon={ClipboardList}
          tone="default"
        />
        <SummaryCard
          label="Timesheets"
          value={countText(period.timesheetCount)}
          sublabel={`All time ${countText(allTime.timesheetCount)}`}
          icon={FileSpreadsheet}
          tone="default"
        />
      </div>

      <Panel>
        <PanelHeader
          title="Hours and pay"
          description={`${companyName ?? "All companies"}, month by month`}
        />
        <StatsTrendChart variant="payroll" months={months} />
      </Panel>

      <Panel>
        <PanelHeader title="Month by month" description="Newest first." />
        <TableWrap>
          <Table className="min-w-[820px]">
            <THead>
              <TR>
                <TH>Month</TH>
                <TH>Status</TH>
                <TH align="right">Staff</TH>
                <TH align="right">Hours</TH>
                <TH align="right">Amount</TH>
                <TH align="right">Sheets</TH>
                <TH align="right">Timesheets</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map(({ m, prev }) => (
                <PayrollMonthRow key={m.month} m={m} prev={prev} />
              ))}
              <TR className="border-t-2 border-t-border-strong bg-white/[0.04] font-semibold">
                <TD>All time</TD>
                <TD>
                  <span className="text-xs font-normal text-muted-foreground">—</span>
                </TD>
                <TD align="right" mono>
                  {countText(allTime.staffCount)}
                </TD>
                <TD align="right" mono>
                  {hoursText(allTime.hours)}
                </TD>
                <TD align="right" mono>
                  {formatMoney(allTime.amount)}
                </TD>
                <TD align="right" mono>
                  {countText(allTime.sheetCount)}
                </TD>
                <TD align="right" mono>
                  {countText(allTime.timesheetCount)}
                </TD>
              </TR>
            </TBody>
          </Table>
        </TableWrap>
        <p className="border-t border-border px-4 py-2.5 text-[11px] text-muted-foreground">
          Timesheets show 0 where uploaded timesheets cannot be linked to a payroll company.
        </p>
      </Panel>

      <Panel>
        <PanelHeader
          title="By payroll company"
          description={
            companies.length === 0
              ? "No payroll activity in this period."
              : `${companies.length} ${companies.length === 1 ? "company" : "companies"} in this period. Select one to focus the page on it.`
          }
          actions={
            companyId ? (
              <button
                type="button"
                onClick={() => onPickCompany(null)}
                className="text-xs font-medium text-primary hover:underline"
              >
                Show all companies
              </button>
            ) : null
          }
        />
        {companies.length === 0 ? (
          <EmptyState
            title="No companies to show"
            description="No payroll lines were found in this period."
          />
        ) : (
          <TableWrap>
            <Table className="min-w-[640px]">
              <THead>
                <TR>
                  <TH>Company</TH>
                  <TH align="right">Staff</TH>
                  <TH align="right">Hours</TH>
                  <TH align="right">Amount</TH>
                </TR>
              </THead>
              <TBody>
                {companies.map((c) => {
                  const selected = c.companyId === companyId;
                  return (
                    <TR
                      key={c.companyId}
                      onClick={() => onPickCompany(selected ? null : c.companyId)}
                      className={cn(selected && "bg-primary/10")}
                    >
                      <TD className="w-[44%] max-w-[360px]">
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={(e) => {
                            e.stopPropagation();
                            onPickCompany(selected ? null : c.companyId);
                          }}
                          className="block w-full truncate text-left font-medium hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/30"
                          title={c.name}
                        >
                          {c.name}
                        </button>
                        <div
                          className="mt-1 h-1 overflow-hidden rounded-full bg-white/[0.08]"
                          aria-hidden="true"
                        >
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-brand-mark to-[oklch(0.65_0.14_190)]"
                            style={{
                              width: `${maxHours > 0 ? Math.max(0, (c.hours / maxHours) * 100) : 0}%`,
                            }}
                          />
                        </div>
                      </TD>
                      <TD align="right" mono>
                        {countText(c.staffCount)}
                      </TD>
                      <TD align="right" mono>
                        {hoursText(c.hours)}
                      </TD>
                      <TD align="right" mono>
                        {formatMoney(c.amount)}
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

function PayrollMonthRow({ m, prev }: { m: PayrollMonth; prev: PayrollMonth | null }) {
  const quiet = isQuietPayrollMonth(m);
  const dim = quiet ? QUIET : "";
  return (
    <TR>
      <TD className={cn("font-medium", dim)}>{monthLabel(m.month)}</TD>
      <TD>
        <Pill tone={statusTone(m.status)}>{statusLabel(m.status)}</Pill>
      </TD>
      <TD align="right" mono className={dim}>
        {countText(m.staffCount)}
      </TD>
      <TD align="right" mono className={dim}>
        {hoursText(m.hours)}
      </TD>
      <TD align="right" mono className={dim}>
        {formatMoney(m.amount)}
        {prev ? <ChangeBadge pct={pctChange(m.amount, prev.amount)} /> : null}
      </TD>
      <TD align="right" mono className={dim}>
        {countText(m.sheetCount)}
      </TD>
      <TD align="right" mono className={dim}>
        {countText(m.timesheetCount)}
      </TD>
    </TR>
  );
}
