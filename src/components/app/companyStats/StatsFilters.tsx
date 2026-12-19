import { useMemo } from "react";
import { FilterBar } from "@/components/app/FilterBar";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { StatsClientOption, StatsCompanyOption, StatsKind } from "@/lib/companyStats/data";
import { PERIOD_OPTIONS } from "@/lib/companyStats/format";

/** Radix Select cannot hold an empty value, so "All ..." uses this marker. */
const ALL = "__all__";

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/** Years offered in the Year select: this year and the three before it, newest first. */
function yearChoices(): string[] {
  const y = new Date().getFullYear();
  return [y, y - 1, y - 2, y - 3].map(String);
}

export interface StatsFiltersProps {
  kind: StatsKind;
  /** Companies of the current tab (already limited to what this user may see). */
  companies: StatsCompanyOption[];
  /** Clients this user may see (used on the billing tab only). */
  clients: StatsClientOption[];
  companyId: string | null;
  clientId: string | null;
  months: number;
  /** Chosen year ("2026") or null for all. With no year the Period select decides the range. */
  year: string | null;
  /** Chosen month 1-12 or null for all months of the year. */
  month: number | null;
  onYearChange: (year: string | null) => void;
  onMonthChange: (month: number | null) => void;
  onCompanyChange: (id: string | null) => void;
  onClientChange: (id: string | null) => void;
  onMonthsChange: (months: number) => void;
}

/**
 * Company / Client / Period selects. They are direct children of `FilterBar` so the app's
 * `lf-filterbar` styling lays them out (one line when it fits, wrapping on phones).
 */
export function StatsFilters({
  kind,
  companies,
  clients,
  companyId,
  clientId,
  months,
  year,
  month,
  onYearChange,
  onMonthChange,
  onCompanyChange,
  onClientChange,
  onMonthsChange,
}: StatsFiltersProps) {
  // Only the clients of the chosen company; with "All companies" every visible client.
  const clientChoices = useMemo(
    () => (companyId ? clients.filter((c) => c.companyId === companyId) : clients),
    [clients, companyId],
  );
  const sortedCompanies = useMemo(
    () => [...companies].sort((a, b) => a.name.localeCompare(b.name, "en-GB")),
    [companies],
  );
  const sortedClients = useMemo(
    () => [...clientChoices].sort((a, b) => a.name.localeCompare(b.name, "en-GB")),
    [clientChoices],
  );

  return (
    <FilterBar>
      <Select value={companyId ?? ALL} onValueChange={(v) => onCompanyChange(v === ALL ? null : v)}>
        <SelectTrigger aria-label={kind === "billing" ? "Billing company" : "Payroll company"}>
          <SelectValue placeholder="All companies" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All companies</SelectItem>
          {sortedCompanies.map((c) => (
            <SelectItem key={c.id} value={c.id}>
              {c.active ? c.name : `${c.name} (inactive)`}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      {kind === "billing" ? (
        <Select value={clientId ?? ALL} onValueChange={(v) => onClientChange(v === ALL ? null : v)}>
          <SelectTrigger aria-label="Client">
            <SelectValue placeholder="All clients" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All clients</SelectItem>
            {sortedClients.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}

      <Select
        value={year ?? ALL}
        onValueChange={(v) => {
          if (v === ALL) {
            onYearChange(null);
            onMonthChange(null);
          } else onYearChange(v);
        }}
      >
        <SelectTrigger aria-label="Year">
          <SelectValue placeholder="All years" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All years</SelectItem>
          {yearChoices().map((y) => (
            <SelectItem key={y} value={y}>
              {y}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={month ? String(month) : ALL}
        onValueChange={(v) => {
          if (v === ALL) onMonthChange(null);
          else {
            onMonthChange(Number(v));
            // A month needs a year: use this year when none is chosen yet.
            if (!year) onYearChange(String(new Date().getFullYear()));
          }
        }}
      >
        <SelectTrigger aria-label="Month">
          <SelectValue placeholder="All months" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>All months</SelectItem>
          {MONTH_NAMES.map((name, i) => (
            <SelectItem key={name} value={String(i + 1)}>
              {name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <Select
        value={String(months)}
        onValueChange={(v) => onMonthsChange(Number(v))}
        disabled={Boolean(year)}
      >
        <SelectTrigger aria-label="Period" title={year ? "Clear Year to use Period" : undefined}>
          <SelectValue placeholder="Period" />
        </SelectTrigger>
        <SelectContent>
          {PERIOD_OPTIONS.map((p) => (
            <SelectItem key={p.value} value={String(p.value)}>
              {p.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </FilterBar>
  );
}
