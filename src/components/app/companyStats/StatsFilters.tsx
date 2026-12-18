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

export interface StatsFiltersProps {
  kind: StatsKind;
  /** Companies of the current tab (already limited to what this user may see). */
  companies: StatsCompanyOption[];
  /** Clients this user may see (used on the billing tab only). */
  clients: StatsClientOption[];
  companyId: string | null;
  clientId: string | null;
  months: number;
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

      <Select value={String(months)} onValueChange={(v) => onMonthsChange(Number(v))}>
        <SelectTrigger aria-label="Period">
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
