import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ReceiptText, Wallet } from "@/lib/icons";
import { SummaryCard } from "@/components/app/SummaryCard";
import { EmptyState, Panel, PanelHeader, TableWrap } from "@/components/app/Panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { getPaymentProjection } from "@/lib/actions/companyStats";
import { SalaryCover } from "./SalaryCover";
import type {
  PaymentProjectionResult,
  ProjectionInvoice,
  ProjectionMonth,
} from "@/lib/companyStats/data";
import { addMonths } from "@/lib/companyStats/data";
import { countText, monthLabel, monthShort } from "@/lib/companyStats/format";
import { formatDate, formatMoney, round2 } from "@/lib/ledger/calc";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { cn } from "@/lib/utils";

const QUIET = "text-muted-foreground";

interface Props {
  companyId: string | null;
  clientId: string | null;
  /** Months back shown (the screen's Period select). */
  months: number;
  /** A month ("yyyy-mm") picked in the Month filter: the cards and detail show that month. */
  focusMonth?: string | null;
  companyName: string | null;
}

/** Shows "—" instead of £0.00 so empty cells do not shout. */
const moneyOrDash = (n: number) => (Math.abs(n) < 0.005 ? "—" : formatMoney(n));

export function ProjectionView({
  companyId,
  clientId,
  months,
  focusMonth = null,
  companyName,
}: Props) {
  const q = useQuery({
    queryKey: ["companyStats", "projection", companyId, clientId, months],
    queryFn: () => unwrap(getPaymentProjection({ data: { companyId, clientId, months } })),
    placeholderData: keepPreviousData,
  });

  if (q.isError && !q.data) {
    return (
      <Panel>
        <EmptyState
          title="The payment projection could not be loaded"
          description={errorMessage(q.error, "Please try again.")}
          action={
            <Button size="sm" variant="outline" onClick={() => void q.refetch()}>
              Try again
            </Button>
          }
        />
      </Panel>
    );
  }
  if (!q.data) {
    return (
      <div role="status" aria-label="Loading payment projection" className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {Array.from({ length: 4 }, (_, i) => (
            <Skeleton key={i} className="h-28 w-full" />
          ))}
        </div>
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  return (
    <div aria-busy={q.isFetching} className={cn(q.isFetching && "opacity-60 transition-opacity")}>
      <ProjectionBody
        data={q.data}
        companyName={companyName}
        months={months}
        focusMonth={focusMonth}
      />
    </div>
  );
}

function ProjectionBody({
  data,
  companyName,
  months,
  focusMonth,
}: {
  data: PaymentProjectionResult;
  companyName: string | null;
  months: number;
  focusMonth: string | null;
}) {
  const thisMonth = data.asOf.slice(0, 7);
  const [selected, setSelected] = useState<string>(focusMonth ?? thisMonth);
  // Picking a month in the filter moves the detail to that month too.
  useEffect(() => {
    setSelected(focusMonth ?? thisMonth);
  }, [focusMonth, thisMonth]);
  const [needText, setNeedText] = useState("");
  const [order, setOrder] = useState<"oldest" | "biggest">("oldest");

  const current = data.months.find((m) => m.phase === "current");
  // The cards show the last complete month: work done and money received in it.
  const prevMonthKey = addMonths(thisMonth, -1);
  // With a month picked in the filter, the cards show that month instead.
  const cardMonthKey = focusMonth ?? prevMonthKey;
  const prev = data.months.find((m) => m.month === cardMonthKey);
  const received = current?.received ?? 0;
  const stillDue = current?.expected ?? 0;
  const comingThisMonth = round2(received + stillDue);
  const cardMonth = focusMonth ? prev : current;
  const cardStillDue = cardMonth?.expected ?? 0;
  const cardTotal = round2((cardMonth?.received ?? 0) + cardStillDue);

  const need = Number(needText.replace(/[,£\s]/g, ""));
  const hasNeed = Number.isFinite(need) && need > 0;
  const gap = hasNeed ? Math.max(0, round2(need - comingThisMonth)) : 0;

  // Overdue invoices in chase order, with the running total, and which ones are needed to cover the gap.
  const chase = useMemo(() => {
    const list = [...data.overdue];
    if (order === "biggest")
      list.sort((a, b) => b.owed - a.owed || a.dueDate.localeCompare(b.dueDate));
    let running = 0;
    return list.map((inv) => {
      const before = running;
      running = round2(running + inv.owed);
      return { inv, running, needed: gap > 0 && before < gap };
    });
  }, [data.overdue, order, gap]);
  const neededRows = chase.filter((c) => c.needed);
  const neededTotal = neededRows.length > 0 ? neededRows[neededRows.length - 1]!.running : 0;

  const noActivity =
    data.overdue.length === 0 &&
    data.upcoming.length === 0 &&
    data.payments.length === 0 &&
    data.months.every((m) => m.earned === 0);
  if (noActivity) {
    return (
      <Panel>
        <EmptyState
          title="Nothing to project yet"
          description={
            companyName
              ? `${companyName} has no invoices or payments for this selection.`
              : "There are no invoices or payments for this selection."
          }
        />
      </Panel>
    );
  }

  const selectedMonth = data.months.find((m) => m.month === selected) ?? current ?? data.months[0]!;
  const receivedInMonth = data.payments.filter((p) => p.date.slice(0, 7) === selectedMonth.month);
  const dueInMonth = data.upcoming.filter((i) => i.dueDate.slice(0, 7) === selectedMonth.month);

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          label={`Work done in ${monthLabel(cardMonthKey)}`}
          value={formatMoney(prev?.earned ?? 0)}
          sublabel="Billed for that month, before VAT"
          icon={ReceiptText}
          tone="default"
        />
        <SummaryCard
          label={`Money received in ${monthLabel(cardMonthKey)}`}
          value={formatMoney(prev?.received ?? 0)}
          sublabel="Payments that arrived in that month, from any invoice month"
          icon={Wallet}
          tone="success"
        />
        <SummaryCard
          label={focusMonth ? `Still due in ${monthLabel(focusMonth)}` : "Still due this month"}
          value={formatMoney(cardStillDue)}
          sublabel={`${formatMoney(cardTotal)} in total for ${focusMonth ? "that" : "this"} month`}
          icon={Wallet}
          tone="default"
          title="Unpaid invoices whose due date is later this month"
        />
        <SummaryCard
          label="Overdue payments stuck"
          value={formatMoney(data.overdueTotal)}
          sublabel={`${countText(data.overdue.length)} invoices past their due date`}
          icon={AlertTriangle}
          tone={data.overdueTotal > 0 ? "danger" : "success"}
        />
      </div>

      <Panel>
        <PanelHeader
          title="Chase planner"
          description="Type the amount you need this month. The list shows which overdue invoices to chase to cover the rest."
        />
        <div className="space-y-4 p-4">
          <div className="flex flex-wrap items-end gap-4">
            <label className="block text-xs text-muted-foreground">
              Amount I need this month (£)
              <Input
                inputMode="decimal"
                value={needText}
                onChange={(e) => setNeedText(e.target.value)}
                placeholder="e.g. 20,000"
                className="num mt-1 w-48"
              />
            </label>
            <div className="text-xs text-muted-foreground">
              Coming in this month:{" "}
              <span className="num text-foreground">{formatMoney(comingThisMonth)}</span>
              {hasNeed ? (
                <>
                  {" · "}
                  {gap > 0 ? (
                    <>
                      Still missing:{" "}
                      <span className="num font-semibold text-destructive">{formatMoney(gap)}</span>
                    </>
                  ) : (
                    <span className="font-medium text-success">
                      Covered without chasing overdue
                    </span>
                  )}
                </>
              ) : null}
            </div>
            <div className="ml-auto flex gap-1" role="group" aria-label="Order of overdue invoices">
              <Button
                size="sm"
                variant={order === "oldest" ? "default" : "outline"}
                onClick={() => setOrder("oldest")}
              >
                Oldest first
              </Button>
              <Button
                size="sm"
                variant={order === "biggest" ? "default" : "outline"}
                onClick={() => setOrder("biggest")}
              >
                Biggest first
              </Button>
            </div>
          </div>

          {gap > 0 ? (
            <p className="text-sm" role="status">
              {data.overdueTotal + 0.004 >= gap ? (
                <>
                  Chase the {countText(neededRows.length)} highlighted{" "}
                  {neededRows.length === 1 ? "invoice" : "invoices"} below to collect{" "}
                  <span className="num font-semibold">{formatMoney(neededTotal)}</span> and cover
                  the {formatMoney(gap)} gap.
                </>
              ) : (
                <>
                  All overdue invoices together ({formatMoney(data.overdueTotal)}) are still{" "}
                  <span className="num font-semibold text-destructive">
                    {formatMoney(round2(gap - data.overdueTotal))}
                  </span>{" "}
                  short of the gap.
                </>
              )}
            </p>
          ) : null}
        </div>
        {chase.length === 0 ? (
          <EmptyState
            title="No overdue invoices"
            description="Everything past its due date has been paid."
          />
        ) : (
          <TableWrap>
            <Table className="min-w-[820px]">
              <THead>
                <TR>
                  <TH>Invoice</TH>
                  <TH>Client</TH>
                  <TH>Due date</TH>
                  <TH align="right">Days late</TH>
                  <TH align="right">Still owed</TH>
                  <TH align="right">Running total</TH>
                </TR>
              </THead>
              <TBody>
                {chase.map(({ inv, running, needed }) => (
                  <TR key={inv.invoiceId} className={cn(needed && "bg-primary/10")}>
                    <TD className="font-medium">
                      {inv.number}
                      {needed ? <span className="ml-2 text-xs text-primary">Chase</span> : null}
                    </TD>
                    <TD className="max-w-[260px] truncate" title={inv.clientName}>
                      {inv.clientName}
                    </TD>
                    <TD>{formatDate(inv.dueDate)}</TD>
                    <TD align="right" mono className="text-destructive">
                      {countText(inv.daysLate)}
                    </TD>
                    <TD align="right" mono>
                      {formatMoney(inv.owed)}
                    </TD>
                    <TD align="right" mono className={needed ? "" : QUIET}>
                      {formatMoney(running)}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        )}
      </Panel>

      <SalaryCover data={data} months={months} />

      <Panel>
        <PanelHeader
          title="Month by month"
          description="Money in by the month it arrived, and money expected by invoice due date. Select a month for the detail."
        />
        <TableWrap>
          <Table className="min-w-[720px]">
            <THead>
              <TR>
                <TH>Month</TH>
                <TH align="right">Earned (billed)</TH>
                <TH align="right">Received</TH>
                <TH align="right">Expected to receive</TH>
              </TR>
            </THead>
            <TBody>
              {data.months.map((m) => (
                <MonthRow
                  key={m.month}
                  m={m}
                  selected={m.month === selectedMonth.month}
                  onSelect={() => setSelected(m.month)}
                />
              ))}
              {data.laterExpected > 0.004 ? (
                <TR>
                  <TD className={QUIET}>
                    Later than {monthLabel(data.months[data.months.length - 1]!.month)}
                  </TD>
                  <TD align="right" mono className={QUIET}>
                    —
                  </TD>
                  <TD align="right" mono className={QUIET}>
                    —
                  </TD>
                  <TD align="right" mono>
                    {formatMoney(data.laterExpected)}
                  </TD>
                </TR>
              ) : null}
            </TBody>
          </Table>
        </TableWrap>
        <p className="px-4 pb-3 pt-2 text-xs text-muted-foreground">
          Received includes VAT. Overdue invoices are not placed in a month: they are listed in the
          chase planner above.
        </p>
      </Panel>

      <Panel>
        <PanelHeader
          title={`Detail for ${monthLabel(selectedMonth.month)}`}
          description={
            selectedMonth.phase === "future"
              ? "Invoices expected to fall due in this month."
              : "Payments received in this month, and invoices still due in it."
          }
        />
        <div className="grid gap-5 p-4 lg:grid-cols-2">
          {selectedMonth.phase !== "future" ? (
            <div>
              <h3 className="mb-2 text-sm font-semibold">
                Received ({formatMoney(selectedMonth.received)})
              </h3>
              {receivedInMonth.length === 0 ? (
                <p className="text-sm text-muted-foreground">No payments in this month.</p>
              ) : (
                <TableWrap>
                  <Table className="min-w-[420px]">
                    <THead>
                      <TR>
                        <TH>Date</TH>
                        <TH>Client</TH>
                        <TH>Invoice</TH>
                        <TH align="right">Amount</TH>
                      </TR>
                    </THead>
                    <TBody>
                      {receivedInMonth.map((p) => (
                        <TR key={p.id}>
                          <TD>{formatDate(p.date)}</TD>
                          <TD className="max-w-[180px] truncate" title={p.clientName}>
                            {p.clientName}
                          </TD>
                          <TD>{p.invoiceNumber}</TD>
                          <TD align="right" mono>
                            {formatMoney(p.amount)}
                          </TD>
                        </TR>
                      ))}
                    </TBody>
                  </Table>
                </TableWrap>
              )}
            </div>
          ) : null}
          <div>
            <h3 className="mb-2 text-sm font-semibold">
              {selectedMonth.phase === "past"
                ? "Not paid yet"
                : `Due in this month (${formatMoney(selectedMonth.expected)})`}
            </h3>
            {selectedMonth.phase === "past" ? (
              <p className="text-sm text-muted-foreground">
                Anything from this month that is still unpaid is in the overdue list above.
              </p>
            ) : dueInMonth.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                No unpaid invoices fall due in this month.
              </p>
            ) : (
              <DueTable rows={dueInMonth} />
            )}
          </div>
        </div>
      </Panel>

      <Panel>
        <PanelHeader
          title="Invoice month vs payment month"
          description="Each row is the month the work was invoiced. Each column is the month the money arrived."
        />
        <TableWrap>
          <Table className="min-w-[900px]">
            <THead>
              <TR>
                <TH>Invoiced in</TH>
                <TH align="right">Invoiced (ex VAT)</TH>
                <TH align="right">Earlier</TH>
                {data.matrixColumns.map((c) => (
                  <TH key={c} align="right">
                    {monthShort(c)}
                  </TH>
                ))}
                <TH align="right">Not paid yet</TH>
              </TR>
            </THead>
            <TBody>
              {[...data.matrix].reverse().map((row) => (
                <TR key={row.month}>
                  <TD className="font-medium">{monthLabel(row.month)}</TD>
                  <TD align="right" mono>
                    {moneyOrDash(row.invoiced)}
                  </TD>
                  <TD align="right" mono className={QUIET}>
                    {moneyOrDash(row.earlier)}
                  </TD>
                  {data.matrixColumns.map((c) => (
                    <TD key={c} align="right" mono className={row.paid[c] ? "" : QUIET}>
                      {moneyOrDash(row.paid[c] ?? 0)}
                    </TD>
                  ))}
                  <TD align="right" mono className={row.unpaid > 0.004 ? "text-warning" : QUIET}>
                    {moneyOrDash(row.unpaid)}
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        </TableWrap>
      </Panel>
    </div>
  );
}

function MonthRow({
  m,
  selected,
  onSelect,
}: {
  m: ProjectionMonth;
  selected: boolean;
  onSelect: () => void;
}) {
  const dim = m.phase === "past" ? QUIET : "";
  return (
    <TR onClick={onSelect} className={cn("cursor-pointer", selected && "bg-primary/10")}>
      <TD className={cn("font-medium", dim)}>
        <button
          type="button"
          aria-pressed={selected}
          onClick={(e) => {
            e.stopPropagation();
            onSelect();
          }}
          className="text-left hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/30"
        >
          {monthLabel(m.month)}
        </button>
        {m.phase === "current" ? (
          <span className="ml-2 text-xs text-primary">This month</span>
        ) : null}
      </TD>
      <TD align="right" mono className={dim}>
        {m.phase === "future" ? "—" : moneyOrDash(m.earned)}
      </TD>
      <TD
        align="right"
        mono
        className={m.phase === "future" ? QUIET : m.received > 0 ? "text-success" : dim}
      >
        {m.phase === "future" ? "—" : moneyOrDash(m.received)}
      </TD>
      <TD align="right" mono className={dim}>
        {m.phase === "past" ? "—" : moneyOrDash(m.expected)}
      </TD>
    </TR>
  );
}

function DueTable({ rows }: { rows: ProjectionInvoice[] }) {
  return (
    <TableWrap>
      <Table className="min-w-[420px]">
        <THead>
          <TR>
            <TH>Due</TH>
            <TH>Client</TH>
            <TH>Invoice</TH>
            <TH align="right">Owed</TH>
          </TR>
        </THead>
        <TBody>
          {rows.map((i) => (
            <TR key={i.invoiceId}>
              <TD>{formatDate(i.dueDate)}</TD>
              <TD className="max-w-[180px] truncate" title={i.clientName}>
                {i.clientName}
              </TD>
              <TD>{i.number}</TD>
              <TD align="right" mono>
                {formatMoney(i.owed)}
              </TD>
            </TR>
          ))}
        </TBody>
      </Table>
    </TableWrap>
  );
}
