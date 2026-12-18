import { useMemo } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatMoney } from "@/lib/ledger/calc";
import type { BillingMonth, PayrollMonth } from "@/lib/companyStats/data";
import { hoursText, monthLabel, monthShort, pctText } from "@/lib/companyStats/format";
import { cn } from "@/lib/utils";

const TICK = { fontSize: 11, fill: "var(--color-muted-foreground)" } as const;
const TOOLTIP_STYLE = {
  fontSize: 12,
  borderRadius: 12,
  background: "var(--color-popover)",
  color: "var(--color-popover-foreground)",
  border: "1px solid oklch(1 0 0 / 0.12)",
  boxShadow: "0 12px 30px -10px rgba(0,0,0,0.6)",
} as const;

const moneyTick = (v: number) =>
  Math.abs(v) < 1000 ? `£${v}` : `£${Number((v / 1000).toFixed(1))}k`;
const hoursTick = (v: number) =>
  Math.abs(v) < 1000 ? `${v}` : `${Number((v / 1000).toFixed(1))}k`;

export type TrendChartProps =
  { variant: "billing"; months: BillingMonth[] } | { variant: "payroll"; months: PayrollMonth[] };

interface Point {
  month: string;
  short: string;
  full: string;
  a: number; // billing: billed, payroll: hours
  b: number; // billing: received, payroll: amount
}

/**
 * Billing: grouped bars, Billed vs Received per month.
 * Payroll: bars for hours with a line for the pay amount on a second axis.
 * Months arrive oldest -> newest and contiguous (zero months are included, so no gaps).
 */
export function StatsTrendChart(props: TrendChartProps) {
  const { variant } = props;
  const points = useMemo<Point[]>(() => {
    if (props.variant === "billing") {
      return props.months.map((m) => ({
        month: m.month,
        short: monthShort(m.month),
        full: monthLabel(m.month),
        a: m.billed,
        b: m.received,
      }));
    }
    return props.months.map((m) => ({
      month: m.month,
      short: monthShort(m.month),
      full: monthLabel(m.month),
      a: m.hours,
      b: m.amount,
    }));
  }, [props]);

  const summary =
    variant === "billing"
      ? `Bar chart of billed and received money for ${points.length} months.`
      : `Chart of payroll hours and pay for ${points.length} months.`;

  return (
    <div role="img" aria-label={summary} className="h-56 px-2 pb-2 pt-3 sm:h-64 lg:h-72">
      <ResponsiveContainer width="100%" height="100%">
        {variant === "billing" ? (
          <BarChart data={points} margin={{ top: 4, right: 12, left: 4, bottom: 0 }} barGap={4}>
            <defs>
              <linearGradient id="csBilled" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="oklch(0.82 0.16 170)" />
                <stop offset="100%" stopColor="oklch(0.6 0.13 185)" />
              </linearGradient>
              <linearGradient id="csReceived" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="oklch(0.72 0.16 245)" />
                <stop offset="100%" stopColor="oklch(0.5 0.17 255)" />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="2 4" vertical={false} stroke="oklch(1 0 0 / 0.1)" />
            <XAxis
              dataKey="short"
              tick={TICK}
              tickLine={false}
              axisLine={false}
              interval="preserveStartEnd"
              minTickGap={12}
            />
            <YAxis
              tick={TICK}
              tickLine={false}
              axisLine={false}
              width={52}
              tickFormatter={moneyTick}
            />
            <Tooltip
              formatter={(v) => formatMoney(Number(v))}
              labelFormatter={(_l, payload) =>
                (payload?.[0]?.payload as Point | undefined)?.full ?? ""
              }
              cursor={{ fill: "oklch(1 0 0)", opacity: 0.05 }}
              contentStyle={TOOLTIP_STYLE}
              labelStyle={{ color: "var(--color-muted-foreground)" }}
              itemStyle={{ color: "var(--color-popover-foreground)" }}
            />
            <Legend
              verticalAlign="bottom"
              align="left"
              wrapperStyle={{
                fontSize: 12,
                paddingLeft: 12,
                color: "var(--color-muted-foreground)",
              }}
              iconType="circle"
              iconSize={8}
            />
            <Bar
              dataKey="a"
              name="Billed"
              fill="url(#csBilled)"
              radius={[6, 6, 0, 0]}
              maxBarSize={28}
            />
            <Bar
              dataKey="b"
              name="Received"
              fill="url(#csReceived)"
              radius={[6, 6, 0, 0]}
              maxBarSize={28}
            />
          </BarChart>
        ) : (
          <ComposedChart data={points} margin={{ top: 4, right: 4, left: 4, bottom: 0 }}>
            <defs>
              <linearGradient id="csHours" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="oklch(0.82 0.16 170)" />
                <stop offset="100%" stopColor="oklch(0.6 0.13 185)" />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="2 4" vertical={false} stroke="oklch(1 0 0 / 0.1)" />
            <XAxis
              dataKey="short"
              tick={TICK}
              tickLine={false}
              axisLine={false}
              interval="preserveStartEnd"
              minTickGap={12}
            />
            <YAxis
              yAxisId="hours"
              tick={TICK}
              tickLine={false}
              axisLine={false}
              width={44}
              tickFormatter={hoursTick}
            />
            <YAxis
              yAxisId="amount"
              orientation="right"
              tick={TICK}
              tickLine={false}
              axisLine={false}
              width={52}
              tickFormatter={moneyTick}
            />
            <Tooltip
              formatter={(v, name) =>
                name === "Hours" ? `${hoursText(Number(v))} h` : formatMoney(Number(v))
              }
              labelFormatter={(_l, payload) =>
                (payload?.[0]?.payload as Point | undefined)?.full ?? ""
              }
              cursor={{ fill: "oklch(1 0 0)", opacity: 0.05 }}
              contentStyle={TOOLTIP_STYLE}
              labelStyle={{ color: "var(--color-muted-foreground)" }}
              itemStyle={{ color: "var(--color-popover-foreground)" }}
            />
            <Legend
              verticalAlign="bottom"
              align="left"
              wrapperStyle={{
                fontSize: 12,
                paddingLeft: 12,
                color: "var(--color-muted-foreground)",
              }}
              iconType="circle"
              iconSize={8}
            />
            <Bar
              yAxisId="hours"
              dataKey="a"
              name="Hours"
              fill="url(#csHours)"
              radius={[6, 6, 0, 0]}
              maxBarSize={28}
            />
            <Line
              yAxisId="amount"
              dataKey="b"
              name="Amount"
              type="monotone"
              stroke="oklch(0.72 0.16 245)"
              strokeWidth={2}
              dot={{ r: 2.5, fill: "oklch(0.72 0.16 245)", strokeWidth: 0 }}
              activeDot={{ r: 4 }}
            />
          </ComposedChart>
        )}
      </ResponsiveContainer>
    </div>
  );
}

/**
 * Small up/down marker for "change vs previous month". Nothing is shown when there is no
 * sensible comparison. `goodWhenUp` colours rises green and falls red (money billed);
 * otherwise the marker stays neutral (payroll pay, where more is not "better").
 */
export function ChangeBadge({
  pct,
  goodWhenUp = false,
}: {
  pct: number | null;
  goodWhenUp?: boolean;
}) {
  if (pct === null || !Number.isFinite(pct)) return null;
  const flat = Math.abs(pct) < 0.05;
  const up = pct > 0;
  const tone = flat
    ? "text-muted-foreground"
    : goodWhenUp
      ? up
        ? "text-success"
        : "text-destructive"
      : "text-muted-foreground";
  return (
    <span
      className={cn("ml-1.5 inline-flex items-center gap-0.5 text-[10.5px] font-semibold", tone)}
      title={
        flat
          ? "No change vs previous month"
          : `${up ? "Up" : "Down"} ${pctText(pct)} vs previous month`
      }
    >
      {flat ? (
        <span aria-hidden="true">–</span>
      ) : (
        <svg viewBox="0 0 12 12" className="size-2.5" aria-hidden="true">
          <path
            d={up ? "M6 10V2M2.5 5.5 6 2l3.5 3.5" : "M6 2v8M2.5 6.5 6 10l3.5-3.5"}
            fill="none"
            stroke="currentColor"
            strokeWidth={1.8}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      )}
      <span>{flat ? "0.0%" : pctText(pct)}</span>
      {flat ? null : <span className="sr-only">{up ? "up" : "down"} vs previous month</span>}
    </span>
  );
}
