import { TimesheetList } from "@/components/app/timesheets/TimesheetList";
import { printTimesheetReport } from "@/lib/timesheets/print";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState, useRef } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  FileText,
  Info,
  RefreshCw,
  Search,
  Upload,
} from "@/lib/icons";
import { usePermissions } from "@/lib/ledger/permissions";
import { RequireView } from "@/components/app/RequireView";
import { EmptyState, Panel, PanelHeader } from "@/components/app/Panel";
import { FilterBar } from "@/components/app/FilterBar";
import { ExportMenu } from "@/components/app/ExportMenu";
import { IconAction } from "@/components/ui/icon-action";
import { MonthRail } from "@/components/app/timesheets/MonthRail";
import { TimesheetKpiStrip } from "@/components/app/timesheets/TimesheetKpiStrip";
import { Skeleton, SkeletonRows } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { SheetCheckPanel } from "@/components/app/timesheets/SheetCheckPanel";
import { UploadTimesheetDialog } from "@/components/app/timesheets/TimesheetDialogs";
import { downloadTimesheetReport } from "@/lib/timesheets/reportExport";
import {
  confirmTimesheetStaff,
  deleteTimesheetSheet,
  getTimesheetReportPage,
  getTimesheetSheet,
  listTimesheetMonths,
  listTimesheetSheets,
  calculateTimesheetPay,
  recheckTimesheetBatch,
  recheckTimesheetSheet,
  acceptTimesheetRow,
  unacceptTimesheetRow,
  editTimesheetRow,
  getTimesheetPayInfo,
  saveTimesheetAccount,
  addTimesheetPayment,
  saveTimesheetExpenses,
  deleteTimesheetPayment,
  setTimesheetStatedAccepted,
  correctTimesheetIdentity,
  timesheetMonthLock,
  setTimesheetMonthLock,
} from "@/lib/actions/timesheets";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { fmtHours, type SheetStatus, type TimesheetSheet } from "@/lib/timesheets/data";
import type { SheetNav } from "@/components/app/timesheets/SheetCheckPanel";
import { formatMoney } from "@/lib/ledger/calc";

export const Route = createFileRoute("/timesheets/")({
  head: () => ({
    meta: [
      { title: "Timesheet Check — LedgerFlow" },
      {
        name: "description",
        content: "Check the hours staff send you against your own shift records.",
      },
    ],
  }),
  component: TimesheetsPage,
});

function TimesheetsPage() {
  // The real gate is the "timesheets" permission checked inside every server function;
  // the checks below only decide which buttons to show.
  return (
    <RequireView module="dashboard">
      <TimesheetsPageContent />
    </RequireView>
  );
}

const ALL = "all";
const PAGE_SIZE = 100;
/** The Excel report is built from this many sheets at most, fetched 50 at a time. */
const REPORT_MAX_SHEETS = 1000;
const REPORT_STEP = 50;

/** Ids of the sheets that match a filter, in list order, up to `cap` (light calls, no shift rows). */
async function fetchSheetIds(
  filter: { month: string; search: string; status: SheetStatus | typeof ALL },
  cap: number,
): Promise<string[]> {
  const ids: string[] = [];
  for (let pageNo = 1; ids.length < cap; pageNo++) {
    const res = await unwrap(
      listTimesheetSheets({ data: { ...filter, page: pageNo, pageSize: 100 } }),
    );
    ids.push(...res.items.map((i) => i.id));
    if (res.items.length === 0 || pageNo * 100 >= res.total) break;
  }
  return ids.slice(0, cap);
}

function TimesheetsPageContent() {
  const { isAdmin, can, ready } = usePermissions();
  const canView = can("timesheets", "view");
  const canCreate = can("timesheets", "create");
  const canEdit = can("timesheets", "edit");
  const canDelete = can("timesheets", "delete");
  const canApprove = can("timesheets", "approve");
  const canSeeStaff = can("staff", "view");
  const qc = useQueryClient();
  const [openId, setOpenId] = useState<string | null>(null);
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState<string>(ALL);
  const [month, setMonth] = useState<string>("");
  const [page, setPage] = useState(1);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; staffName: string } | null>(null);
  const deleteButton = useRef<HTMLButtonElement>(null);
  const deleting = useRef(false);
  const [progress, setProgress] = useState("");
  /** The sheet that was open a moment ago: the list scrolls back to it. */
  const [focusId, setFocusId] = useState<string | null>(null);
  const lastReviewIdx = useRef(0);

  // Search is sent to the server a moment after typing stops.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const monthsQ = useQuery({
    queryKey: ["timesheets", "months"],
    queryFn: () => unwrap(listTimesheetMonths()),
    enabled: ready && canView,
  });
  const months = monthsQ.data ?? [];
  const activeMonth = month || months[0]?.month || ALL;

  const filter = {
    month: activeMonth,
    search,
    status: status as SheetStatus | typeof ALL,
  };
  const listQ = useQuery({
    queryKey: ["timesheets", "list", filter, page],
    queryFn: () => unwrap(listTimesheetSheets({ data: { ...filter, page, pageSize: PAGE_SIZE } })),
    enabled: ready && canView && !monthsQ.isLoading,
    placeholderData: keepPreviousData,
  });
  const list = listQ.data;

  const openQ = useQuery({
    queryKey: ["timesheets", "one", openId],
    queryFn: () => unwrap(getTimesheetSheet({ data: { id: openId ?? "" } })),
    enabled: ready && canView && openId !== null,
  });

  const payQ = useQuery({
    queryKey: ["timesheets", "pay", openId],
    queryFn: () => unwrap(getTimesheetPayInfo({ data: { sheetId: openId ?? "" } })),
    enabled: ready && canView && openId !== null && openQ.data?.status !== "staff_not_found",
  });

  // For Previous / Next / "Next to review" on a single sheet (ids only, so it stays light).
  const navQ = useQuery({
    queryKey: ["timesheets", "nav", filter],
    queryFn: () => fetchSheetIds(filter, 1000),
    enabled: ready && canView && openId !== null,
    staleTime: 30_000,
  });
  const reviewQ = useQuery({
    queryKey: ["timesheets", "review", activeMonth],
    queryFn: async () => [
      ...(await fetchSheetIds({ month: activeMonth, search: "", status: "needs_review" }, 500)),
      ...(await fetchSheetIds({ month: activeMonth, search: "", status: "staff_not_found" }, 500)),
    ],
    enabled: ready && canView && openId !== null,
    staleTime: 30_000,
  });

  const lockMonth = openQ.data?.month ?? activeMonth;
  const lockQ = useQuery({
    queryKey: ["timesheets", "lock", lockMonth],
    queryFn: () => unwrap(timesheetMonthLock({ data: { month: lockMonth } })),
    enabled: ready && canView && lockMonth !== ALL,
    refetchInterval: 30_000,
  });
  const locked = lockQ.data?.locked ?? false;
  const lockUnknown = lockMonth !== ALL && (lockQ.isPending || lockQ.isError);
  const lockControl =
    lockMonth !== ALL ? (
      <div className="lf-lockbar">
        <span className="text-xs">
          {lockQ.isError
            ? "Month lock could not be loaded. Check the required SQL migration."
            : lockQ.isPending
              ? "Loading month status…"
              : locked
                ? `${lockMonth} is locked${lockQ.data?.changedBy ? ` by ${lockQ.data.changedBy}` : ""}`
                : `${lockMonth} is open for checking`}
        </span>
        {locked ? (
          isAdmin ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || lockUnknown}
              onClick={() =>
                void guarded(async () => {
                  await unwrap(
                    setTimesheetMonthLock({ data: { month: lockMonth, locked: false } }),
                  );
                  await refresh();
                  toast.success("Month reopened.");
                }, "Could not reopen the month.")
              }
            >
              Reopen month
            </Button>
          ) : (
            <span className="text-xs text-muted-foreground">Only an admin can reopen it.</span>
          )
        ) : canApprove ? (
          <Button
            variant="outline"
            size="sm"
            disabled={busy || lockUnknown}
            onClick={() =>
              void guarded(async () => {
                await unwrap(setTimesheetMonthLock({ data: { month: lockMonth, locked: true } }));
                await refresh();
                toast.success("Month locked.");
              }, "Could not lock the month. Every sheet must be ready (or have its differences accepted) before locking.")
            }
          >
            Lock checked month
          </Button>
        ) : null}
      </div>
    ) : null;

  // Salary Sheet figures change when a shift is edited or a payment is added, so refresh those too.
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["timesheets"] });
    void qc.invalidateQueries({ queryKey: ["salary"] });
    void qc.invalidateQueries({ queryKey: ["staff"] });
  };

  // Sheets uploaded before pay existed have no pay yet: fill it in by itself, once, so nobody
  // has to press "Check again" just to see Rate / Pay hours / Amount.
  const payCalcTried = useRef(false);
  const payMissing = list?.summary.payMissing ?? 0;
  useEffect(() => {
    if (!canEdit || payMissing === 0 || payCalcTried.current) return;
    payCalcTried.current = true;
    void (async () => {
      try {
        for (let i = 0; i < 300; i++) {
          const step = await unwrap(calculateTimesheetPay({ data: { limit: 10 } }));
          if (step.processed === 0 || step.remaining === 0) break;
        }
        await refresh();
      } catch {
        // Silent: the summary card still says how many sheets are not calculated yet.
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, payMissing]);

  async function guarded(fn: () => Promise<void>, fallback: string) {
    setBusy(true);
    try {
      await fn();
    } catch (err) {
      toast.error(errorMessage(err, fallback));
    } finally {
      setBusy(false);
    }
  }

  async function downloadReport(sheets: readonly TimesheetSheet[]) {
    try {
      await downloadTimesheetReport(sheets);
    } catch (err) {
      toast.error(errorMessage(err, "The report could not be made."));
    }
  }

  async function downloadAll(format: "excel" | "pdf" = "excel") {
    await guarded(async () => {
      const all: TimesheetSheet[] = [];
      const total = Math.min(list?.total ?? 0, REPORT_MAX_SHEETS);
      for (let offset = 0; offset < total; offset += REPORT_STEP) {
        setProgress(`Getting sheets ${Math.min(offset + REPORT_STEP, total)} of ${total}…`);
        const part = await unwrap(
          getTimesheetReportPage({ data: { ...filter, offset, limit: REPORT_STEP } }),
        );
        all.push(...part);
      }
      setProgress("");
      if (all.length === 0) {
        toast.info("There is nothing to put in the report.");
        return;
      }
      if (format === "pdf") await printTimesheetReport(all);
      else await downloadTimesheetReport(all);
      if ((list?.total ?? 0) > REPORT_MAX_SHEETS) {
        toast.info(
          `The report has the first ${REPORT_MAX_SHEETS} sheets. Use search or a status filter for the rest.`,
        );
      }
    }, "The report could not be made.");
    setProgress("");
  }

  async function recheckMonth() {
    if (activeMonth === ALL) return;
    await guarded(async () => {
      let cursor: string | null = null;
      let done = 0;
      let changed = 0;
      do {
        setProgress(`Checking again… ${done} sheets done`);
        const step: { processed: number; changed: number; nextCursor: string | null } =
          await unwrap(recheckTimesheetBatch({ data: { month: activeMonth, cursor, limit: 10 } }));
        done += step.processed;
        changed += step.changed;
        cursor = step.nextCursor;
      } while (cursor);
      setProgress("");
      await refresh();
      toast.success(`${done} sheets checked again, ${changed} changed.`);
    }, "The sheets could not be checked again.");
    setProgress("");
  }

  const deleteDialog = (
    <AlertDialog
      open={deleteTarget !== null}
      onOpenChange={(v) => {
        if (!busy && !v) setDeleteTarget(null);
      }}
    >
      <AlertDialogContent
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          deleteButton.current?.focus();
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>Delete timesheet for {deleteTarget?.staffName}?</AlertDialogTitle>
          <AlertDialogDescription>
            The uploaded sheet and its comparison will be removed. Staff and salary shift records
            stay unchanged. You can upload the file again afterwards.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep it</AlertDialogCancel>
          <Button
            ref={deleteButton}
            variant="destructive"
            disabled={busy}
            onClick={() => {
              if (!deleteTarget || deleting.current) return;
              const id = deleteTarget.id;
              deleting.current = true;
              void guarded(async () => {
                await unwrap(deleteTimesheetSheet({ data: { id } }));
                setDeleteTarget(null);
                if (openId === id) setOpenId(null);
                await refresh();
                toast.success("Sheet deleted.");
              }, "Could not delete this sheet.").finally(() => {
                deleting.current = false;
              });
            }}
          >
            {busy ? "Deleting…" : "Delete sheet"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  const sum = list?.summary;
  const items = list?.items ?? [];
  const total = list?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  if (!ready) return null;
  if (!canView) {
    return (
      <Panel>
        <EmptyState
          title="You don't have access to this"
          description="Ask an administrator to give you Timesheet Check access in your user profile."
        />
      </Panel>
    );
  }

  if (openId) {
    const open = openQ.data;
    const navIds = navQ.data ?? [];
    const navIndex = navIds.indexOf(openId);
    const reviewIds = reviewQ.data ?? [];
    const reviewAt = reviewIds.indexOf(openId);
    if (reviewAt >= 0) lastReviewIdx.current = reviewAt;
    const reviewLeft = reviewIds.filter((id) => id !== openId).length;
    // When the sheet just left the review list (it was fixed), the next one has moved into its place.
    const reviewNextId =
      reviewAt >= 0
        ? (reviewIds[reviewAt + 1] ?? reviewIds.find((id) => id !== openId))
        : reviewIds[Math.min(lastReviewIdx.current, Math.max(0, reviewIds.length - 1))];
    const goTo = (id: string | undefined) => {
      if (id && id !== openId) setOpenId(id);
    };
    const prevId = navIndex > 0 ? navIds[navIndex - 1] : undefined;
    const nextId = navIndex >= 0 ? navIds[navIndex + 1] : undefined;
    const closeSheet = () => {
      if (navIndex >= 0) setPage(Math.floor(navIndex / PAGE_SIZE) + 1);
      setFocusId(openId);
      setOpenId(null);
    };
    const sheetNav: SheetNav = {
      position: navIndex >= 0 ? navIndex + 1 : null,
      total: navIds.length || total,
      ...(prevId ? { onPrev: () => goTo(prevId) } : {}),
      ...(nextId ? { onNext: () => goTo(nextId) } : {}),
      reviewLeft,
      ...(reviewNextId && reviewNextId !== openId
        ? { onNextReview: () => goTo(reviewNextId) }
        : {}),
    };
    if (openQ.isLoading) {
      return (
        <div className="space-y-4">
          <Skeleton className="h-8 w-64" />
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-20" />
            ))}
          </div>
          <SkeletonRows rows={6} />
        </div>
      );
    }
    if (!open) {
      return (
        <Panel>
          <EmptyState title="This sheet is gone" description="It may have been deleted." />
          <div className="flex justify-center pb-6">
            <Button onClick={() => setOpenId(null)}>Back to all sheets</Button>
          </div>
        </Panel>
      );
    }
    return (
      <div className="space-y-3">
        {lockControl}
        <SheetCheckPanel
          key={open.id + ":" + open.sourceName + ":" + open.sourceNi + ":" + open.sourceDob}
          sheet={open}
          nav={sheetNav}
          busy={busy || locked || lockUnknown}
          onBack={closeSheet}
          onDownload={() => void downloadReport([open])}
          onPrint={() =>
            void guarded(() => printTimesheetReport([open]), "Could not open the PDF receipt.")
          }
          {...(canEdit && open.matchedBy === "name" && !open.staffConfirmed
            ? {
                onConfirm: () =>
                  void guarded(async () => {
                    await unwrap(confirmTimesheetStaff({ data: { id: open.id } }));
                    await refresh();
                    toast.success("Match confirmed.");
                  }, "Could not confirm the match."),
              }
            : {})}
          {...(canEdit
            ? {
                onRecheck: () =>
                  void guarded(async () => {
                    await unwrap(recheckTimesheetSheet({ data: { id: open.id } }));
                    await refresh();
                    toast.success("Checked again.");
                  }, "Could not check this sheet again."),
              }
            : {})}
          {...(canEdit && canSeeStaff
            ? {
                onCorrectIdentity: (name: string, ni: string, dob: string) =>
                  void guarded(async () => {
                    const result = await unwrap(
                      correctTimesheetIdentity({ data: { id: open.id, name, ni, dob } }),
                    );
                    await refresh();
                    toast.success(
                      result?.status === "staff_not_found"
                        ? "Identity saved. No unique matching staff member was found."
                        : "Identity saved and checked again.",
                    );
                  }, "Could not correct the sheet identity."),
              }
            : {})}
          payBusy={busy}
          payInfo={payQ.data ?? null}
          {...(canApprove && can("salary", "edit")
            ? {
                onEditRow: (rowId: string, hours: number, rate: number, note: string) =>
                  void guarded(async () => {
                    const res = await unwrap(
                      editTimesheetRow({ data: { rowId, hours, rate, note } }),
                    );
                    await refresh();
                    if (res.salaryUpdated)
                      toast.success("Shift saved here and in the Salary Sheet.");
                    else
                      toast.warning(
                        res.salaryNote
                          ? `Shift saved on the timesheet only. ${res.salaryNote}`
                          : "Shift saved on the timesheet only.",
                      );
                  }, "Could not save this shift."),
              }
            : {})}
          {...(canEdit && canSeeStaff && can("staff", "edit")
            ? {
                onSaveAccount: (a: {
                  accountHolderName: string;
                  accountNumber: string;
                  sortCode: string;
                }) =>
                  void guarded(async () => {
                    await unwrap(saveTimesheetAccount({ data: { sheetId: open.id, ...a } }));
                    await refresh();
                    toast.success("Account details saved.");
                  }, "Could not save the account details."),
              }
            : {})}
          {...(can("salary", "edit")
            ? {
                onAddPayment: (p: {
                  date: string;
                  amount: number;
                  method: string;
                  reference: string;
                  notes: string;
                }) =>
                  void guarded(async () => {
                    await unwrap(
                      addTimesheetPayment({
                        data: {
                          sheetId: open.id,
                          ...p,
                          method: p.method as "Cash" | "Bank Transfer" | "Cheque" | "Other",
                        },
                      }),
                    );
                    await refresh();
                    toast.success("Payment added (also in the Salary Sheet).");
                  }, "Could not add the payment."),
              }
            : {})}
          {...(can("salary", "edit")
            ? {
                onSaveExpenses: (expenses: { amount: number; note?: string }[]) =>
                  void guarded(async () => {
                    await unwrap(saveTimesheetExpenses({ data: { sheetId: open.id, expenses } }));
                    await refresh();
                    toast.success("Expenses saved (also in the Salary Sheet).");
                  }, "Could not save the expenses."),
              }
            : {})}
          {...(can("salary", "delete")
            ? {
                onDeletePayment: (paymentId: string) =>
                  void guarded(async () => {
                    await unwrap(deleteTimesheetPayment({ data: { sheetId: open.id, paymentId } }));
                    await refresh();
                    toast.success("Payment removed.");
                  }, "Could not remove the payment."),
              }
            : {})}
          {...(canApprove
            ? {
                onAcceptRow: (rowId: string, note: string, actualHours: number) =>
                  void guarded(async () => {
                    await unwrap(acceptTimesheetRow({ data: { rowId, note, actualHours } }));
                    await refresh();
                    toast.success("Difference accepted.");
                  }, "Could not accept this difference."),
                onUnacceptRow: (rowId: string) =>
                  void guarded(async () => {
                    await unwrap(unacceptTimesheetRow({ data: { rowId } }));
                    await refresh();
                    toast.success("Acceptance withdrawn.");
                  }, "Could not withdraw the acceptance."),
                onAcceptStated: (note: string) =>
                  void guarded(async () => {
                    await unwrap(
                      setTimesheetStatedAccepted({ data: { id: open.id, accept: true, note } }),
                    );
                    await refresh();
                    toast.success("Difference accepted.");
                  }, "Could not accept this difference."),
                onUnacceptStated: () =>
                  void guarded(async () => {
                    await unwrap(
                      setTimesheetStatedAccepted({
                        data: { id: open.id, accept: false, note: "" },
                      }),
                    );
                    await refresh();
                    toast.success("Acceptance withdrawn.");
                  }, "Could not withdraw the acceptance."),
              }
            : {})}
          {...(canDelete
            ? { onDelete: () => setDeleteTarget({ id: open.id, staffName: open.staffName }) }
            : {})}
        />
        {deleteDialog}
      </div>
    );
  }

  const filtered = Boolean(search) || status !== ALL;
  const pickStatus = (next: string) => {
    setStatus(status === next ? ALL : next);
    setPage(1);
  };
  const exportBusy = busy || Boolean(progress);

  return (
    <div className="lf-tsg-page">
      <div className="lf-tsg-head">
        <div className="min-w-0">
          <h1 className="text-xl font-semibold text-foreground">Timesheet Check</h1>
          <p className="lf-tsg-sub">Compare the hours staff sent with your own shift records.</p>
        </div>
        <div className="lf-tsg-headtools">
          {progress ? <span className="lf-tsg-progress">{progress}</span> : null}
          {canEdit ? (
            <Button
              variant="outline"
              size="sm"
              disabled={busy || activeMonth === ALL || (sum?.total ?? 0) === 0}
              onClick={() => void recheckMonth()}
            >
              <RefreshCw className="size-4" /> Check month
            </Button>
          ) : null}
          <ExportMenu
            busy={exportBusy}
            disabled={total === 0}
            items={[
              {
                label: "Report (Excel)",
                icon: FileSpreadsheet,
                onSelect: () => void downloadAll(),
              },
              {
                label: "Print / PDF receipts",
                icon: FileText,
                onSelect: () => void downloadAll("pdf"),
              },
            ]}
          />
          {canCreate ? (
            <Button
              size="sm"
              disabled={busy || locked || lockUnknown}
              onClick={() => setUploadOpen(true)}
            >
              <Upload className="size-4" /> Upload timesheets
            </Button>
          ) : null}
        </div>
      </div>

      <MonthRail
        months={months}
        active={activeMonth}
        allValue={ALL}
        onSelect={(m) => {
          setMonth(m);
          setPage(1);
        }}
        summary={sum}
        locked={locked}
        lockKnown={!lockUnknown}
        trailing={lockControl}
      />

      <TimesheetKpiStrip
        label="Totals for this month"
        items={[
          {
            key: "all",
            label: activeMonth === ALL ? "Sheets" : "Sheets this month",
            value: String(sum?.total ?? 0),
            onClick: () => {
              setStatus(ALL);
              setPage(1);
            },
            active: status === ALL,
          },
          {
            key: "ready",
            label: "All matching",
            value: String(sum?.ready ?? 0),
            tone: "success",
            onClick: () => pickStatus("ready"),
            active: status === "ready",
          },
          {
            key: "review",
            label: "Need a look",
            value: String(sum?.needsReview ?? 0),
            tone: sum?.needsReview ? "warning" : "success",
            onClick: () => pickStatus("needs_review"),
            active: status === "needs_review",
          },
          {
            key: "missing",
            label: "Staff not found",
            value: String(sum?.notFound ?? 0),
            tone: sum?.notFound ? "danger" : "success",
            hint: "Check the name / NI read from the sheet",
            onClick: () => pickStatus("staff_not_found"),
            active: status === "staff_not_found",
          },
          {
            key: "hours",
            label: "Hours to pay",
            value: fmtHours(sum?.payHours ?? 0),
            tone: sum?.payMissing ? "warning" : "default",
            hint: sum?.payMissing
              ? `${sum.payMissing} sheet(s) not calculated yet (locked month or still working)`
              : "Matched rows + accepted actual hours",
          },
          {
            key: "pay",
            label: "Total payment",
            value: formatMoney(sum?.payAmount ?? 0),
            tone: sum?.needsReview || sum?.payMissing ? "warning" : "success",
            hint: sum?.needsReview
              ? "Rows still to look at are not included yet"
              : "Hours to pay × rate",
          },
        ]}
      />

      <Panel className="lf-tsg-panel">
        <FilterBar className="lf-tsg-toolbar">
          <span className="lf-tsg-count">
            {total.toLocaleString("en-GB")} sheet{total === 1 ? "" : "s"}
            {filtered ? " match" : ""}
          </span>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              aria-label="Search timesheets by staff or file name"
              placeholder="Search name or file"
              className="h-8 pl-8"
            />
          </div>
          <Select
            value={status}
            onValueChange={(v) => {
              setStatus(v);
              setPage(1);
            }}
          >
            <SelectTrigger className="h-8" aria-label="Filter timesheets by status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All statuses</SelectItem>
              <SelectItem value="ready">All matching</SelectItem>
              <SelectItem value="needs_review">Needs a look</SelectItem>
              <SelectItem value="staff_not_found">Staff not found</SelectItem>
            </SelectContent>
          </Select>
          <IconAction
            label="How the figures are worked out"
            icon={Info}
            tone="neutral"
            tooltip="Sheet hours are compared with imported shifts for the same staff member and month. Difference = sheet minus recorded hours (accepted differences are not counted). Pay = matched rows + the actual hours entered when accepting, × rate. * = rows still to look at are not included yet. Hover a row to see its file and upload time."
          />
        </FilterBar>

        <div className="lf-tsg-scroll">
          {listQ.isLoading ? (
            <SkeletonRows rows={8} />
          ) : listQ.isError ? (
            <EmptyState
              title="The sheets could not be loaded"
              description={errorMessage(listQ.error, "Please try again.")}
            />
          ) : items.length === 0 ? (
            <EmptyState
              title={(sum?.total ?? 0) === 0 ? "No sheets yet" : "No sheets match"}
              description={
                (sum?.total ?? 0) === 0
                  ? "Upload the Excel or CSV timesheets your staff sent."
                  : "Try a different search or status."
              }
              {...((sum?.total ?? 0) === 0 && canCreate && !locked
                ? {
                    action: (
                      <Button size="sm" onClick={() => setUploadOpen(true)}>
                        <Upload className="size-4" /> Upload first timesheet
                      </Button>
                    ),
                  }
                : {})}
            />
          ) : (
            <TimesheetList
              items={items}
              disabled={busy || locked || lockUnknown}
              onOpen={setOpenId}
              showMonth={activeMonth === ALL}
              focusId={focusId}
              {...(canDelete ? { onDelete: setDeleteTarget } : {})}
            />
          )}
        </div>

        {total > 0 ? (
          <Pager
            page={page}
            pages={pages}
            total={total}
            pageSize={PAGE_SIZE}
            onPage={(n) => setPage(Math.min(pages, Math.max(1, n)))}
          />
        ) : null}
      </Panel>

      {deleteDialog}
      <UploadTimesheetDialog
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        onOpenExisting={(id, m) => {
          setUploadOpen(false);
          setMonth(m);
          setQ("");
          setSearch("");
          setStatus(ALL);
          setPage(1);
          setOpenId(id);
        }}
        onSaved={(m) => {
          setMonth(m);
          setPage(1);
        }}
      />
    </div>
  );
}

/** Compact pager under the grid: range, previous / next and a "go to page" box. */
function Pager({
  page,
  pages,
  total,
  pageSize,
  onPage,
}: {
  page: number;
  pages: number;
  total: number;
  pageSize: number;
  onPage: (n: number) => void;
}) {
  const [draft, setDraft] = useState(String(page));
  useEffect(() => setDraft(String(page)), [page]);
  const from = (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const go = () => {
    const n = Number.parseInt(draft, 10);
    if (Number.isFinite(n)) onPage(n);
    else setDraft(String(page));
  };
  return (
    <div className="lf-tsg-pager">
      <span className="num">
        {from.toLocaleString("en-GB")}–{to.toLocaleString("en-GB")} of{" "}
        {total.toLocaleString("en-GB")}
      </span>
      {pages > 1 ? (
        <div className="lf-tsg-pager-btns">
          <IconAction
            label="Previous page"
            icon={ChevronLeft}
            tone="neutral"
            disabled={page <= 1}
            onClick={() => onPage(page - 1)}
          />
          <label className="lf-tsg-goto">
            Page
            <input
              inputMode="numeric"
              aria-label="Go to page"
              value={draft}
              onChange={(e) => setDraft(e.target.value.replace(/[^0-9]/g, ""))}
              onBlur={go}
              onKeyDown={(e) => {
                if (e.key === "Enter") go();
              }}
            />
            of {pages.toLocaleString("en-GB")}
          </label>
          <IconAction
            label="Next page"
            icon={ChevronRight}
            tone="neutral"
            disabled={page >= pages}
            onClick={() => onPage(page + 1)}
          />
        </div>
      ) : null}
    </div>
  );
}
