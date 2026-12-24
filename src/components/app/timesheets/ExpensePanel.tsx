import { useEffect, useState } from "react";

import { ExpensesEditor } from "@/components/app/salary/ExpensesEditor";
import { Button } from "@/components/ui/button";
import { Check } from "@/lib/icons";
import { formatMoney } from "@/lib/ledger/calc";
import { fromExpenseDrafts, toExpenseDrafts, type ExpenseDraft } from "@/lib/payroll/expenseDrafts";
import type { TimesheetPayInfo } from "@/lib/actions/timesheets";

/**
 * What the staff member wrote as expenses on the timesheet, next to what our system holds.
 * The system figure is editable and is saved on the Salary Sheet line of that month.
 */
export function ExpensePanel({
  info,
  sheetExpense,
  busy,
  monthLabel,
  onSave,
}: {
  info: TimesheetPayInfo;
  sheetExpense: number;
  busy: boolean;
  monthLabel: string;
  onSave?: (expenses: { amount: number; note?: string }[]) => void;
}) {
  const pay = info.pay;
  const saved = pay?.expenses ?? [];
  const savedKey = JSON.stringify(saved);
  const [rows, setRows] = useState<ExpenseDraft[]>(() => toExpenseDrafts(saved));
  useEffect(() => {
    setRows(toExpenseDrafts(saved));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedKey, info.staffId]);

  if (!info.staffId || !pay) return null;
  const canEdit = Boolean(onSave) && pay.hasSalaryMonth && !pay.salaryClosed;
  const changed = JSON.stringify(fromExpenseDrafts(rows)) !== savedKey;
  const onSheet = Math.round(sheetExpense * 100) / 100;

  return (
    <section aria-label="Expenses" className="rounded-xl border border-border p-4 sm:p-5">
      <h2 className="text-base font-semibold text-foreground">Expenses — {monthLabel}</h2>
      <div className="my-3 flex flex-wrap items-center gap-4 text-sm">
        <span>
          On this timesheet: <b className="num">{formatMoney(onSheet)}</b>
        </span>
        <span>
          In our system: <b className="num">{formatMoney(pay.expensesTotal)}</b>
        </span>
        {canEdit && onSheet > 0 ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => setRows(toExpenseDrafts([{ amount: onSheet, note: "From timesheet" }]))}
          >
            Use timesheet amount
          </Button>
        ) : null}
      </div>
      <ExpensesEditor rows={rows} onChange={setRows} disabled={!canEdit} />
      {canEdit ? (
        <Button
          size="sm"
          className="mt-2"
          disabled={busy || !changed}
          onClick={() => onSave?.(fromExpenseDrafts(rows))}
        >
          <Check className="size-4" /> Save expenses
        </Button>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          {!pay.hasSalaryMonth
            ? `Create the ${monthLabel} Salary Sheet first to edit expenses.`
            : pay.salaryClosed
              ? "This Salary Sheet month is closed."
              : "You don't have permission to edit expenses."}
        </p>
      )}
    </section>
  );
}
