import { useMemo } from "react";
import { AlertTriangle, CheckCircle2, FileMinus, ReceiptText, Wallet } from "@/lib/icons";
import { SummaryCard } from "@/components/app/SummaryCard";
import { EmptyState, Panel, PanelHeader, TableWrap } from "@/components/app/Panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { ChangeBadge, StatsTrendChart } from "@/components/app/companyStats/StatsTrendChart";
import { formatMoney } from "@/lib/ledger/calc";
import type { BillingMonth, CompanyStatsResult } from "@/lib/companyStats/data";
import {
  countText,
  isQuietBillingMonth,
  monthLabel,
  pctChange,
  sumBilling,
} from "@/lib/companyStats/format";
import { cn } from "@/lib/utils";

export type BillingResult = Extract<CompanyStatsResult, { kind: "billing" }>;

const QUIET = "text-muted-foreground";

interface Props {
  data: BillingResult;
  /** Name of the selected company, or null for "All companies". */
  companyName: string | null;
  clientId: string | null;
  onPickClient: (clientId: string | null) => void;
}

export function BillingStatsView({ data, companyName, clientId, onPickClient }: Props) {
  const { months, allTime, clients } = data;
  const period = useMemo(() => sumBilling(months), [months]);

  // Newest first for the table; the change is measured against the month before it.
  const rows = useMemo(
    () => months.map((m, i) => ({ m, prev: i > 0 ? months[i - 1]! : null })).reverse(),
    [months],
  );

  const allTimeEmpty = allTime.invoiceCount === 0 && allTime.creditNoteCount === 0;
  if (allTimeEmpty) {
    return (
      <Panel>
        <EmptyState
          title="No invoices yet"
          description={
            companyName
              ? `${companyName} has no invoices or credit notes for this selection.`
              : "There are no invoices or credit notes for this selection."
          }
        />
      </Panel>
    );
  }

  const label = months.length === 1 ? "this month" : `last ${months.length} months`;
  const maxBilled = Math.max(0, ...clients.map((c) => c.billed));

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        <SummaryCard
          label="Billed"
          value={formatMoney(period.billed)}
          sublabel={`All time ${formatMoney(allTime.billed)}`}
          icon={ReceiptText}
          tone="default"
          title={`Invoiced in the ${label}`}
        />
        <SummaryCard
          label="Received"
          value={formatMoney(period.received)}
          sublabel={`All time ${formatMoney(allTime.received)}`}
          icon={Wallet}
          tone="success"
          title={`Payments received in the ${label}`}
        />
        <SummaryCard
          label="Outstanding"
          value={formatMoney(period.outstanding)}
          sublabel={`All time ${formatMoney(allTime.outstanding)}`}
          icon={AlertTriangle}
          tone={period.outstanding > 0 ? "warning" : "success"}
          title="Still to be paid, as of today"
        />
        <SummaryCard
          label="Overdue"
          value={formatMoney(period.overdue)}
          sublabel={`All time ${formatMoney(allTime.overdue)}`}
          icon={AlertTriangle}
          tone={period.overdue > 0 ? "danger" : "success"}
          title="Past the due date, as of today"
        />
        <SummaryCard
          label="Invoices"
          value={countText(period.invoiceCount)}
          sublabel={`${countText(period.approvedCount)} approved · ${countText(period.unapprovedCount)} unapproved · ${countText(allTime.invoiceCount)} all time`}
          icon={CheckCircle2}
          tone={period.unapprovedCount > 0 ? "warning" : "default"}
        />
        <SummaryCard
          label="Credit notes"
          value={formatMoney(period.creditNoteTotal)}
          sublabel={`${countText(period.creditNoteCount)} notes · all time ${countText(allTime.creditNoteCount)} (${formatMoney(allTime.creditNoteTotal)})`}
          icon={FileMinus}
          tone="default"
        />
      </div>

      <Panel>
        <PanelHeader
          title="Billed vs received"
          description={`${companyName ?? "All companies"}, month by month`}
        />
        <StatsTrendChart variant="billing" months={months} />
      </Panel>

      <Panel>
        <PanelHeader
          title="Month by month"
          description="Newest first. Service month of each invoice."
        />
        <TableWrap>
          <Table className="min-w-[900px]">
            <THead>
              <TR>
                <TH>Month</TH>
                <TH align="right">Invoices</TH>
                <TH align="right">Approved</TH>
                <TH align="right">Unapproved</TH>
                <TH align="right">Billed</TH>
                <TH align="right">Received</TH>
                <TH align="right">Outstanding</TH>
                <TH align="right">Overdue</TH>
                <TH align="right">Credit notes</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map(({ m, prev }) => (
                <BillingMonthRow key={m.month} m={m} prev={prev} />
              ))}
              <TR className="border-t-2 border-t-border-strong bg-white/[0.04] font-semibold">
                <TD>All time</TD>
                <TD align="right" mono>
                  {countText(allTime.invoiceCount)}
                </TD>
                <TD align="right" mono>
                  {countText(allTime.approvedCount)}
                </TD>
                <TD align="right" mono>
                  {countText(allTime.unapprovedCount)}
                </TD>
                <TD align="right" mono>
                  {formatMoney(allTime.billed)}
                </TD>
                <TD align="right" mono>
                  {formatMoney(allTime.received)}
                </TD>
                <TD align="right" mono>
                  {formatMoney(allTime.outstanding)}
                </TD>
                <TD align="right" mono className={allTime.overdue > 0 ? "text-destructive" : ""}>
                  {formatMoney(allTime.overdue)}
                </TD>
                <TD align="right" mono>
                  {allTime.creditNoteCount > 0
                    ? `${countText(allTime.creditNoteCount)} · ${formatMoney(allTime.creditNoteTotal)}`
                    : "—"}
                </TD>
              </TR>
            </TBody>
          </Table>
        </TableWrap>
      </Panel>

      <Panel>
        <PanelHeader
          title={companyName ? `Clients of ${companyName}` : "Clients"}
          description={
            clients.length === 0
              ? "No client activity in this period."
              : `${clients.length} ${clients.length === 1 ? "client" : "clients"} in this period. Select one to focus the page on it.`
          }
          actions={
            clientId ? (
              <button
                type="button"
                onClick={() => onPickClient(null)}
                className="text-xs font-medium text-primary hover:underline"
              >
                Show all clients
              </button>
            ) : null
          }
        />
        {clients.length === 0 ? (
          <EmptyState
            title="No clients to show"
            description="Nothing was invoiced to a client in this period."
          />
        ) : (
          <TableWrap>
            <Table className="min-w-[760px]">
              <THead>
                <TR>
                  <TH>Client</TH>
                  <TH align="right">Invoices</TH>
                  <TH align="right">Billed</TH>
                  <TH align="right">Received</TH>
                  <TH align="right">Outstanding</TH>
                  <TH align="right">Overdue</TH>
                </TR>
              </THead>
              <TBody>
                {clients.map((c) => {
                  const selected = c.clientId === clientId;
                  return (
                    <TR
                      key={c.clientId}
                      onClick={() => onPickClient(selected ? null : c.clientId)}
                      className={cn(selected && "bg-primary/10")}
                    >
                      <TD className="max-w-[320px]">
                        <button
                          type="button"
                          aria-pressed={selected}
                          onClick={(e) => {
                            e.stopPropagation();
                            onPickClient(selected ? null : c.clientId);
                          }}
                          className="block w-full truncate text-left font-medium hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/30"
                          title={c.clientName}
                        >
                          {c.clientName}
                        </button>
                        <div
                          className="mt-1 h-1 overflow-hidden rounded-full bg-white/[0.08]"
                          aria-hidden="true"
                        >
                          <div
                            className="h-full rounded-full bg-gradient-to-r from-brand-mark to-[oklch(0.65_0.14_190)]"
                            style={{
                              width: `${maxBilled > 0 ? Math.max(0, (c.billed / maxBilled) * 100) : 0}%`,
                            }}
                          />
                        </div>
                      </TD>
                      <TD align="right" mono>
                        {countText(c.invoiceCount)}
                      </TD>
                      <TD align="right" mono>
                        {formatMoney(c.billed)}
                      </TD>
                      <TD align="right" mono>
                        {formatMoney(c.received)}
                      </TD>
                      <TD align="right" mono>
                        {formatMoney(c.outstanding)}
                      </TD>
                      <TD align="right" mono className={c.overdue > 0 ? "text-destructive" : QUIET}>
                        {formatMoney(c.overdue)}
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

function BillingMonthRow({ m, prev }: { m: BillingMonth; prev: BillingMonth | null }) {
  const quiet = isQuietBillingMonth(m);
  const dim = quiet ? QUIET : "";
  return (
    <TR>
      <TD className={cn("font-medium", dim)}>{monthLabel(m.month)}</TD>
      <TD align="right" mono className={dim}>
        {countText(m.invoiceCount)}
      </TD>
      <TD align="right" mono className={dim}>
        {countText(m.approvedCount)}
      </TD>
      <TD align="right" mono className={m.unapprovedCount > 0 ? "text-warning" : dim}>
        {countText(m.unapprovedCount)}
      </TD>
      <TD align="right" mono className={dim}>
        {formatMoney(m.billed)}
        {prev ? <ChangeBadge pct={pctChange(m.billed, prev.billed)} goodWhenUp /> : null}
      </TD>
      <TD align="right" mono className={dim}>
        {formatMoney(m.received)}
      </TD>
      <TD align="right" mono className={dim}>
        {formatMoney(m.outstanding)}
      </TD>
      <TD align="right" mono className={m.overdue > 0 ? "text-destructive" : dim}>
        {formatMoney(m.overdue)}
      </TD>
      <TD align="right" mono className={dim}>
        {m.creditNoteCount > 0
          ? `${countText(m.creditNoteCount)} · ${formatMoney(m.creditNoteTotal)}`
          : "—"}
      </TD>
    </TR>
  );
}
