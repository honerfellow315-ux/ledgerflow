import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface KpiChip {
  key: string;
  label: string;
  value: ReactNode;
  tone?: "default" | "success" | "warning" | "danger";
  /** Longer explanation, shown as a tooltip (title) so the strip stays one thin line. */
  hint?: string;
  /** Makes the chip a button, for example to filter the list by this status. */
  onClick?: () => void;
  active?: boolean;
}

/**
 * One thin row of small figures instead of a block of big summary cards. Used on the
 * Timesheet list and on a single sheet, so a lot of data fits on screen without scrolling.
 */
export function TimesheetKpiStrip({
  items,
  className,
  label = "Summary",
}: {
  items: KpiChip[];
  className?: string;
  label?: string;
}) {
  return (
    <div role="group" aria-label={label} className={cn("lf-kpi", className)}>
      {items.map((item) => {
        const body = (
          <>
            <span className="lf-kpi-label">{item.label}</span>
            <span className="lf-kpi-value num">{item.value}</span>
          </>
        );
        const common = {
          "data-tone": item.tone ?? "default",
          title: item.hint,
        } as const;
        return item.onClick ? (
          <button
            key={item.key}
            type="button"
            {...common}
            data-active={item.active ? "true" : undefined}
            aria-pressed={item.active ?? false}
            className="lf-kpi-chip lf-kpi-chip-btn"
            onClick={item.onClick}
          >
            {body}
          </button>
        ) : (
          <div key={item.key} {...common} className="lf-kpi-chip">
            {body}
          </div>
        );
      })}
    </div>
  );
}
