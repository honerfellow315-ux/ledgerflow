import { useEffect, useRef, type KeyboardEvent } from "react";

import { AlertTriangle, Eye, Trash2 } from "@/lib/icons";
import { IconAction } from "@/components/ui/icon-action";
import { SheetStatusBadge } from "./badges";
import { fmtHours, fmtDiff, fmtDateTime, maskNi, FORMAT_LABEL } from "@/lib/timesheets/data";
import { formatMoney } from "@/lib/ledger/calc";
import type { SheetListItem } from "@/lib/timesheets/listTypes";

function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  const a = parts[0]?.[0] ?? "?";
  const b = parts.length > 1 ? (parts[parts.length - 1]?.[0] ?? "") : "";
  return (a + b).toUpperCase();
}

/** File name, format and upload time: moved out of the row into its tooltip to keep rows thin. */
function sheetTitle(s: SheetListItem) {
  const file = `${FORMAT_LABEL[s.format]} · ${s.fileName}${s.sheetLabel ? ` (${s.sheetLabel})` : ""}`;
  return `${file}\nUploaded ${fmtDateTime(s.uploadedAt)}${s.uploadedByName ? ` by ${s.uploadedByName}` : ""}`;
}

function diffTone(s: SheetListItem) {
  if (s.status === "staff_not_found" || s.diff === 0) return "zero";
  return s.diff > 0 ? "up" : "down";
}

/**
 * The uploaded sheets as a dense, Excel-like grid: one thin row per person (md and up) or a
 * compact card (phones). The scrolling, sticky header and paging are handled by the parent
 * (`.lf-tsg-scroll`), so this works the same for 20 sheets or 10,000.
 * Keyboard: Up / Down move between rows, Enter or a click opens the sheet.
 */
export function TimesheetList({
  items,
  disabled,
  onOpen,
  onDelete,
  showMonth = false,
  focusId = null,
}: {
  items: SheetListItem[];
  disabled: boolean;
  onOpen: (id: string) => void;
  /** Left out for people without the Delete permission. */
  onDelete?: (sheet: SheetListItem) => void;
  /** Show the month next to the name (when "All months" is selected). */
  showMonth?: boolean;
  /** The sheet that was open a moment ago: scrolled into view and focused after Back. */
  focusId?: string | null;
}) {
  const tbody = useRef<HTMLTableSectionElement>(null);

  useEffect(() => {
    if (!focusId || !tbody.current) return;
    const row = tbody.current.querySelector<HTMLElement>(`[data-id="${CSS.escape(focusId)}"]`);
    row?.scrollIntoView({ block: "center" });
    row?.focus({ preventScroll: true });
  }, [focusId, items]);

  const move = (from: HTMLElement, delta: number) => {
    const rows = Array.from(tbody.current?.querySelectorAll<HTMLElement>("tr[data-id]") ?? []);
    const at = rows.indexOf(from);
    rows[at + delta]?.focus();
  };

  const onRowKey = (e: KeyboardEvent<HTMLTableRowElement>, id: string) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") {
      e.preventDefault();
      onOpen(id);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      move(e.currentTarget, 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      move(e.currentTarget, -1);
    }
  };

  const record = (s: SheetListItem) =>
    s.status === "staff_not_found" ? "—" : fmtHours(s.recordHours);
  const diff = (s: SheetListItem) => (s.status === "staff_not_found" ? "—" : fmtDiff(s.diff));
  const payHrs = (s: SheetListItem) =>
    s.status === "staff_not_found" || s.payHours === null ? "—" : fmtHours(s.payHours);
  const pay = (s: SheetListItem) =>
    s.status === "staff_not_found" || s.payAmount === null
      ? "—"
      : `${formatMoney(s.payAmount)}${s.issues > 0 ? " *" : ""}`;

  const flags = (s: SheetListItem) => (
    <>
      {s.matchedBy === "name" && !s.staffConfirmed ? (
        <span
          className="lf-tsg-flag"
          title="Found by name only: open the sheet and approve the match"
        >
          <AlertTriangle className="size-3" aria-hidden="true" /> Confirm
        </span>
      ) : null}
      {s.statedMismatch ? (
        <span className="lf-tsg-flag" title="The total written on the file differs from its rows">
          <AlertTriangle className="size-3" aria-hidden="true" /> Total
        </span>
      ) : null}
    </>
  );

  const actions = (s: SheetListItem) => (
    <div className="lf-tsg-actions" onClick={(e) => e.stopPropagation()}>
      <IconAction
        label={`Review ${s.staffName}`}
        tooltip="Review"
        icon={Eye}
        tone="neutral"
        onClick={() => onOpen(s.id)}
      />
      {onDelete ? (
        <IconAction
          label={`Delete timesheet for ${s.staffName}`}
          tooltip="Delete"
          icon={Trash2}
          tone="danger"
          disabled={disabled}
          onClick={() => onDelete(s)}
        />
      ) : null}
    </div>
  );

  return (
    <>
      {/* Phones: one compact card per person. */}
      <ul className="lf-tsg-mlist md:hidden">
        {items.map((s) => (
          <li key={s.id} data-status={s.status} className="lf-tsg-mcard">
            <button type="button" className="lf-tsg-mhead" onClick={() => onOpen(s.id)}>
              <span className="lf-tsg-avatar" aria-hidden="true">
                {initials(s.staffName)}
              </span>
              <span className="lf-tsg-mname">
                <b>{s.staffName}</b>
                <small>
                  {s.monthLabel} · NI {maskNi(s.ni)}
                </small>
              </span>
              <SheetStatusBadge status={s.status} />
            </button>
            <dl className="lf-tsg-mstats">
              <div>
                <dt>Sheet</dt>
                <dd className="num">{fmtHours(s.sheetHours)}</dd>
              </div>
              <div>
                <dt>Recorded</dt>
                <dd className="num">{record(s)}</dd>
              </div>
              <div>
                <dt>Diff</dt>
                <dd className="num" data-diff={diffTone(s)}>
                  {diff(s)}
                </dd>
              </div>
              <div>
                <dt>Pay</dt>
                <dd className="num">{pay(s)}</dd>
              </div>
            </dl>
            <div className="lf-tsg-mfoot">
              <span className="lf-tsg-flags">{flags(s)}</span>
              {actions(s)}
            </div>
          </li>
        ))}
      </ul>

      {/* md and up: the dense grid. */}
      <table className="lf-tsg-table hidden md:table">
        <colgroup>
          <col />
          <col className="lf-c-ni" />
          <col className="lf-c-num" />
          <col className="lf-c-num" />
          <col className="lf-c-num-s" />
          <col className="lf-c-num-s" />
          <col className="lf-c-amt" />
          <col className="lf-c-status" />
          <col className="lf-c-act" />
        </colgroup>
        <thead>
          <tr>
            <th scope="col">Staff</th>
            <th scope="col">NI</th>
            <th scope="col" className="r">
              Sheet
            </th>
            <th scope="col" className="r">
              Recorded
            </th>
            <th scope="col" className="r">
              Diff
            </th>
            <th scope="col" className="r">
              Pay hrs
            </th>
            <th scope="col" className="r">
              Amount
            </th>
            <th scope="col">Status</th>
            <th scope="col" className="r">
              <span className="sr-only">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody ref={tbody}>
          {items.map((s) => (
            <tr
              key={s.id}
              data-id={s.id}
              data-status={s.status}
              tabIndex={0}
              title={sheetTitle(s)}
              className="lf-tsg-row"
              onClick={() => onOpen(s.id)}
              onKeyDown={(e) => onRowKey(e, s.id)}
            >
              <td>
                <span className="lf-tsg-who">
                  <span className="lf-tsg-avatar" aria-hidden="true">
                    {initials(s.staffName)}
                  </span>
                  <span className="lf-tsg-name">{s.staffName}</span>
                  {showMonth ? <span className="lf-tsg-month">{s.monthLabel}</span> : null}
                  {flags(s)}
                </span>
              </td>
              <td className="lf-tsg-ni num">{maskNi(s.ni)}</td>
              <td className="r num">{fmtHours(s.sheetHours)}</td>
              <td className="r num">{record(s)}</td>
              <td className="r num" data-diff={diffTone(s)}>
                {diff(s)}
              </td>
              <td className="r num">{payHrs(s)}</td>
              <td className="r num lf-tsg-amt">{pay(s)}</td>
              <td className="lf-tsg-status">
                <SheetStatusBadge status={s.status} />
              </td>
              <td className="r">{actions(s)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
