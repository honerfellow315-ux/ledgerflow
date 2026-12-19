import { useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertTriangle, ReceiptText, Wallet } from "@/lib/icons";
import { SummaryCard } from "@/components/app/SummaryCard";
import { EmptyState, Panel, PanelHeader, TableWrap } from "@/components/app/Panel";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { Skeleton } from "@/components/ui/skeleton";
import { getSalaryProjection } from "@/lib/actions/companyStats";
import {
  addMonths,
  type PaymentProjectionResult,
  type SalaryMonth,
} from "@/lib/companyStats/data";
import { countText, monthLabel } from "@/lib/companyStats/format";
import { formatMoney, round2 } from "@/lib/ledger/calc";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { cn } from "@/lib/utils";

const QUIET = "text-muted-foreground";
const moneyOrDash = (n: number) => (Math.abs(n) < 0.005 ? "—" : formatMoney(n));

interface Props {
  data: PaymentProjectionResult;
  /** Same Period select as the rest of the screen. */
  months: number;
}

/**
 * "Salary cover": the salary of a month (Salary Sheet) set against the money that arrives in the
 * NEXT month. Example: November's salary sheet is paid out of what comes in during December.
 * Salary is not split by billing company, so it is hidden while a company / client is chosen.
 */
export function SalaryCover({ data, months }: Props) {
  const filtered = Boolean(data.companyId || data.clientId);
  const q = useQuery({
    queryKey: ["companyStats", "salaryProjection", months],
    queryFn: () => unwrap(getSalaryProjection({ data: { months } })),
    placeholderData: keepPreviousData,
    enabled: !filtered,
    retry: false,
  });

  if (filtered) {
    return (
      <Panel>
        <PanelHeader
          title="Salary cover"
          description="Salary is for the whole business, not one billing company or client. Clear the company / client filter to see it."
        />
      </Panel>
    );
  }
  if (q.isError && !q.data) {
    return (
      <Panel>
        <PanelHeader
          title="Salary cover"
          description={errorMessage(q.error, "The salary figures could not be loaded.")}
        />
      </Panel>
    );
  }
  if (!q.data) return <Skeleton className="h-64 w-full" />;
  return (
    <div aria-busy={q.isFetching} className={cn(q.isFetching && "opacity-60 transition-opacity")}>
      <CoverBody data={data} salary={q.data.months} />
    </div>
  );
}

interface CoverRow {
  month: string; // the month the money arrives
  phase: "past" | "current" | "future";
  moneyIn: number; // received + still expected this month
  paidOut: number; // salary cash that left this month
  sal: SalaryMonth | null; // salary sheet of the PREVIOUS month
  left: number | null; // moneyIn - still to pay
}

function CoverBody({ data, salary }: { data: PaymentProjectionResult; salary: SalaryMonth[] }) {
  const thisMonth = data.asOf.slice(0, 7);
  const [selected, setSelected] = useState(thisMonth);

  const rows = useMemo<CoverRow[]>(() => {
    const byMonth = new Map(salary.map((s) => [s.month, s]));
    return data.months.map((m) => {
      const sal = byMonth.get(addMonths(m.month, -1)) ?? null;
      const moneyIn = round2(m.received + m.expected);
      const paidOut = byMonth.get(m.month)?.paidOut ?? 0;
      const left = sal?.hasSheet ? round2(moneyIn - sal.toPay) : null;
      return { month: m.month, phase: m.phase, moneyIn, paidOut, sal, left };
    });
  }, [data.months, salary]);

  const sel = rows.find((r) => r.month === selected) ?? rows.find((r) => r.phase === "current")!;
  const prev = addMonths(sel.month, -1);
  const sal = sel.sal;
  const monthData = data.months.find((m) => m.month === sel.month);

  return (
    <div className="space-y-5">
      <Panel>
        <PanelHeader
          title={`Salary cover: ${monthLabel(prev)} salary vs ${monthLabel(sel.month)} money`}
          description="The salary of a month is normally paid from the money that arrives in the next month. Select a month in the table below to change this view."
        />
        {!sal?.hasSheet ? (
          <EmptyState
            title={`No salary sheet for ${monthLabel(prev)} yet`}
            description="Create the month on the Salary Sheet screen and this panel fills in by itself."
          />
        ) : (
          <div className="space-y-4 p-4">
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
              <SummaryCard
                label={`Salary sheet ${monthLabel(prev)}`}
                value={formatMoney(sal.total)}
                sublabel={`${countText(sal.lines)} staff lines, total amount`}
                icon={ReceiptText}
                tone="default"
              />
              <SummaryCard
                label="Paid through payroll"
                value={formatMoney(sal.payroll)}
                sublabel="Payroll amounts less tax deduction"
                icon={Wallet}
                tone="default"
              />
              <SummaryCard
                label="Paid by cash / bank so far"
                value={formatMoney(sal.cashPaid)}
                sublabel={
                  sel.paidOut > 0
                    ? `${formatMoney(sel.paidOut)} of salary was paid out in ${monthLabel(sel.month)}`
                    : `Nothing paid out in ${monthLabel(sel.month)} yet`
                }
                icon={Wallet}
                tone="success"
              />
              <SummaryCard
                label="Still to pay"
                value={formatMoney(sal.toPay)}
                sublabel={
                  sal.toPay <= 0.004
                    ? "Salary is complete"
                    : sal.overpaid > 0.004
                      ? `${formatMoney(sal.overpaid)} overpaid on other lines`
                      : "Balance of staff not paid in full"
                }
                icon={AlertTriangle}
                tone={sal.toPay > 0.004 ? "danger" : "success"}
              />
            </div>

            <p className="text-sm" role="status">
              Money in {monthLabel(sel.month)}:{" "}
              <span className="num font-semibold">{formatMoney(sel.moneyIn)}</span>
              {monthData && sel.phase !== "future"
                ? ` (${formatMoney(monthData.received)} received + ${formatMoney(monthData.expected)} still due)`
                : ""}
              .{" "}
              {sal.toPay <= 0.004 ? (
                <span className="font-medium text-success">
                  {monthLabel(prev)} salary is fully paid, nothing more to pay from this money.
                </span>
              ) : sel.left !== null && sel.left >= 0 ? (
                <>
                  After paying the remaining{" "}
                  <span className="num font-semibold">{formatMoney(sal.toPay)}</span> of salary,{" "}
                  <span className="num font-semibold text-success">{formatMoney(sel.left)}</span>{" "}
                  is left.
                </>
              ) : (
                <>
                  The remaining salary of{" "}
                  <span className="num font-semibold">{formatMoney(sal.toPay)}</span> is more than
                  the money in: short by{" "}
                  <span className="num font-semibold text-destructive">
                    {formatMoney(Math.abs(sel.left ?? 0))}
                  </span>
                  .
                </>
              )}{" "}
              {data.overdueTotal > 0.004 ? (
                <span className={QUIET}>
                  {formatMoney(data.overdueTotal)} of overdue invoices is not counted here (see the
                  chase planner).
                </span>
              ) : null}
            </p>
          </div>
        )}
      </Panel>

      <Panel>
        <PanelHeader
          title="Salary vs money in, month by month"
          description="Each row is the month the money arrives, set against the salary sheet of the month before it."
        />
        <TableWrap>
          <Table className="min-w-[960px]">
            <THead>
              <TR>
                <TH>Money arrives in</TH>
                <TH align="right">Money in</TH>
                <TH>Salary of</TH>
                <TH align="right">Salary sheet</TH>
                <TH align="right">Payroll</TH>
                <TH align="right">Cash / bank paid</TH>
                <TH align="right">Still to pay</TH>
                <TH align="right">Left after salary</TH>
              </TR>
            </THead>
            <TBody>
              {rows.map((r) => {
                const has = r.sal?.hasSheet ?? false;
                const isSel = r.month === sel.month;
                return (
                  <TR
                    key={r.month}
                    onClick={() => setSelected(r.month)}
                    className={cn("cursor-pointer", isSel && "bg-primary/10")}
                  >
                    <TD className={cn("font-medium", r.phase === "past" && QUIET)}>
                      <button
                        type="button"
                        aria-pressed={isSel}
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelected(r.month);
                        }}
                        className="text-left hover:text-primary focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/30"
                      >
                        {monthLabel(r.month)}
                      </button>
                      {r.phase === "current" ? (
                        <span className="ml-2 text-xs text-primary">This month</span>
                      ) : null}
                    </TD>
                    <TD align="right" mono>
                      {moneyOrDash(r.moneyIn)}
                    </TD>
                    <TD className={QUIET}>{monthLabel(addMonths(r.month, -1))}</TD>
                    <TD align="right" mono className={has ? "" : QUIET}>
                      {has ? moneyOrDash(r.sal!.total) : "no sheet"}
                    </TD>
                    <TD align="right" mono className={has ? "" : QUIET}>
                      {has ? moneyOrDash(r.sal!.payroll) : "—"}
                    </TD>
                    <TD align="right" mono className={has ? "" : QUIET}>
                      {has ? moneyOrDash(r.sal!.cashPaid) : "—"}
                    </TD>
                    <TD
                      align="right"
                      mono
                      className={has && r.sal!.toPay > 0.004 ? "text-warning" : QUIET}
                    >
                      {has ? moneyOrDash(r.sal!.toPay) : "—"}
                    </TD>
                    <TD
                      align="right"
                      mono
                      className={
                        r.left === null ? QUIET : r.left < 0 ? "text-destructive" : "text-success"
                      }
                    >
                      {r.left === null ? "—" : formatMoney(r.left)}
                    </TD>
                  </TR>
                );
              })}
            </TBody>
          </Table>
        </TableWrap>
        <p className="px-4 pb-3 pt-2 text-xs text-muted-foreground">
          Money in = received so far + unpaid invoices still due in that month (VAT included).
          Still to pay = the balances of staff not yet paid in full; overpaid staff do not reduce
          it. Same numbers as the Salary Sheet screen.
        </p>
      </Panel>
    </div>
  );
}
