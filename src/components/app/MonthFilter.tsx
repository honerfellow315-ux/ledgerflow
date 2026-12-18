import { useMemo } from "react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { cn } from "@/lib/utils";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const pad = (n: number) => String(n).padStart(2, "0");

/** First and last day (yyyy-mm-dd) of a "yyyy-mm" month. */
function monthRange(value: string): { from: string; to: string } {
  const [y, m] = value.split("-").map(Number) as [number, number];
  const last = new Date(y, m, 0).getDate();
  return { from: `${y}-${pad(m)}-01`, to: `${y}-${pad(m)}-${pad(last)}` };
}

/** The "yyyy-mm" the range covers exactly, or "" when it is not one whole calendar month. */
function monthOf(from: string, to: string): string {
  if (!from || !to || from.slice(0, 7) !== to.slice(0, 7)) return "";
  const value = from.slice(0, 7);
  const range = monthRange(value);
  return range.from === from && range.to === to ? value : "";
}

/**
 * A small "Month" dropdown for a list page's date filter. Picking a month fills the existing
 * From / To date inputs with that month's first and last day (so the date filter keeps working
 * as before); "All months" clears both. The date inputs stay for custom ranges.
 *
 * Place it directly inside a `FilterBar`, next to the date inputs: the trigger is a normal
 * select button, so the filter bar styles and sizes it like the other selects.
 */
export function MonthFilter({
  from,
  to,
  onChange,
  className,
}: {
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
  className?: string;
}) {
  const current = monthOf(from, to);
  // Newest first: next month, this month, then back 22 months. A month that the current dates
  // already cover is always in the list.
  const options = useMemo(() => {
    const now = new Date();
    const list: { value: string; label: string }[] = [];
    for (let i = 1; i >= -22; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      list.push({
        value: `${d.getFullYear()}-${pad(d.getMonth() + 1)}`,
        label: `${MONTHS[d.getMonth()]} ${d.getFullYear()}`,
      });
    }
    if (current && !list.some((o) => o.value === current)) {
      const [y, m] = current.split("-").map(Number) as [number, number];
      list.push({ value: current, label: `${MONTHS[m - 1]} ${y}` });
    }
    return list;
  }, [current]);

  return (
    <Select
      value={current}
      onValueChange={(value) => {
        if (value === "all") onChange("", "");
        else {
          const range = monthRange(value);
          onChange(range.from, range.to);
        }
      }}
    >
      <SelectTrigger
        className={cn("h-8 w-32 text-[13px]", className)}
        aria-label="Filter by month"
        title="Filter by month"
      >
        <SelectValue placeholder="Month" />
      </SelectTrigger>
      <SelectContent className="max-h-64">
        <SelectItem value="all">All months</SelectItem>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
