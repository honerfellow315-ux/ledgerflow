import { useEffect, useRef, type ReactNode } from "react";

import { CheckCircle2, Circle, Lock } from "@/lib/icons";
import { cn } from "@/lib/utils";

export interface RailMonth {
  month: string;
  label: string;
  sheets: number;
}

export interface MonthSummary {
  total: number;
  ready: number;
  needsReview: number;
  notFound: number;
}

export interface MonthStep {
  done: boolean;
  label: string;
}

/** The month in four steps, so it is always clear what is left before it can be locked. */
function monthSteps(s: MonthSummary, locked: boolean): MonthStep[] {
  const { total: uploaded, notFound, needsReview, ready } = s;
  return [
    { done: uploaded > 0, label: `${uploaded} sheet${uploaded === 1 ? "" : "s"} uploaded` },
    {
      done: notFound === 0,
      label: notFound === 0 ? "Every person found in Staff" : `${notFound} to find in Staff`,
    },
    {
      done: needsReview === 0 && notFound === 0,
      label:
        needsReview === 0
          ? "No differences left to review"
          : `${needsReview} with differences to review or accept`,
    },
    { done: locked, label: locked ? "Month locked" : `${ready} of ${uploaded} ready to lock` },
  ];
}

/**
 * A row of small month cards instead of a dropdown and a checklist. Click a card to look at
 * that month. The open card also shows its progress bar and the next thing left to do.
 */
export function MonthRail({
  months,
  active,
  allValue,
  onSelect,
  summary,
  locked,
  lockKnown,
  trailing,
}: {
  months: RailMonth[];
  /** The selected month ("yyyy-mm") or `allValue`. */
  active: string;
  allValue: string;
  onSelect: (month: string) => void;
  /** Counts for the selected month (not used for "All months"). */
  summary: MonthSummary | undefined;
  locked: boolean;
  lockKnown: boolean;
  /** For example the lock / reopen control. */
  trailing?: ReactNode;
}) {
  const activeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    activeRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);

  const totalSheets = months.reduce((n, m) => n + m.sheets, 0);
  const steps = summary && active !== allValue ? monthSteps(summary, locked) : null;
  const next = steps?.find((s) => !s.done);

  return (
    <div className="lf-rail-row">
      <div className="lf-rail" role="tablist" aria-label="Choose the month">
        <button
          ref={active === allValue ? activeRef : undefined}
          type="button"
          role="tab"
          aria-selected={active === allValue}
          data-active={active === allValue ? "true" : undefined}
          className="lf-mcard"
          onClick={() => onSelect(allValue)}
        >
          <span className="lf-mcard-top">
            <span className="lf-mcard-title">All months</span>
            <span className="lf-mcard-count num">{totalSheets}</span>
          </span>
          <span className="lf-mcard-sub">Every upload</span>
        </button>
        {months.map((m) => {
          const isActive = active === m.month;
          const s = isActive ? summary : undefined;
          const pct = (n: number) => (s && s.total > 0 ? (n / s.total) * 100 : 0);
          return (
            <button
              key={m.month}
              ref={isActive ? activeRef : undefined}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-active={isActive ? "true" : undefined}
              className={cn("lf-mcard", isActive && "lf-mcard-open")}
              onClick={() => onSelect(m.month)}
              title={
                steps && isActive
                  ? steps.map((x) => `${x.done ? "✓" : "○"} ${x.label}`).join("\n")
                  : undefined
              }
            >
              <span className="lf-mcard-top">
                <span className="lf-mcard-title">{m.label}</span>
                <span className="lf-mcard-count num">
                  {isActive && lockKnown && locked ? (
                    <Lock className="size-3" aria-label="Locked" />
                  ) : null}
                  {isActive && s ? s.total : m.sheets}
                </span>
              </span>
              {isActive && s ? (
                <>
                  <span
                    className="lf-mcard-bar"
                    role="img"
                    aria-label={`${s.ready} matching, ${s.needsReview} to look at, ${s.notFound} not found`}
                  >
                    <i data-k="ready" style={{ width: `${pct(s.ready)}%` }} />
                    <i data-k="review" style={{ width: `${pct(s.needsReview)}%` }} />
                    <i data-k="missing" style={{ width: `${pct(s.notFound)}%` }} />
                  </span>
                  <span className="lf-mcard-sub">
                    {next ? (
                      <>
                        <Circle className="size-3" aria-hidden="true" /> {next.label}
                      </>
                    ) : (
                      <>
                        <CheckCircle2 className="size-3 text-success" aria-hidden="true" /> All
                        steps done
                      </>
                    )}
                  </span>
                </>
              ) : (
                <span className="lf-mcard-sub">
                  {m.sheets} sheet{m.sheets === 1 ? "" : "s"}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {trailing ? <div className="lf-rail-trailing">{trailing}</div> : null}
    </div>
  );
}
