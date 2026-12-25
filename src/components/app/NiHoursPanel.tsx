import { useEffect, useRef, useState } from "react";
import { Trash2, Upload } from "@/lib/icons";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { deleteNiMonth, getNiMonth, saveNiMonth } from "@/lib/actions/niHours";
import { dashboardPayrollHours } from "@/lib/actions/dashboardPayroll";
import { unwrap } from "@/lib/unwrap";
import { usePermissions } from "@/lib/ledger/permissions";
import { formatMoney } from "@/lib/ledger/calc";
import {
  alloc,
  defaultStarts,
  mergeByNi,
  r2,
  readSheets,
  removeWeek,
  sharedNis,
  split,
  sum,
  weeks,
  work,
} from "@/lib/niHours/calc";
import type { Guard, NiMonth } from "@/lib/niHours/calc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ConfirmDialog } from "./ConfirmDialog";
import { Panel, PanelHeader, TableWrap } from "./Panel";
import { SummaryCard } from "./SummaryCard";

function Bar({
  label,
  value,
  max,
  note,
}: {
  label: string;
  value: number;
  max: number;
  note?: string;
}) {
  return (
    <div className="grid grid-cols-[9rem_1fr_11rem] items-center gap-2 px-4 py-1 text-xs">
      <span className="truncate">{label}</span>
      <div className="h-3 rounded bg-muted">
        <div
          className="h-3 rounded bg-primary"
          style={{ width: `${max ? Math.min(100, (value / max) * 100) : 0}%` }}
        />
      </div>
      <span className="num text-right">
        {r2(value)} h{note ? ` · ${note}` : ""}
      </span>
    </div>
  );
}

function Split({
  label,
  done,
  total,
  names,
}: {
  label: string;
  done: number;
  total: number;
  names: [string, string];
}) {
  const rest = r2(Math.max(0, total - done));
  const pct = total ? Math.min(100, (done / total) * 100) : 0;
  return (
    <div className="px-4 py-2 text-xs">
      <div className="mb-1 flex flex-wrap justify-between gap-2">
        <span className="font-semibold">
          {label}: {total} h
        </span>
        <span className="num">
          {names[0]} {done} h, {names[1]} {rest} h
        </span>
      </div>
      <div className="flex h-5 overflow-hidden rounded bg-muted">
        <div className="bg-primary" style={{ width: `${pct}%` }} />
        {total ? <div className="bg-amber-500" style={{ width: `${100 - pct}%` }} /> : null}
      </div>
    </div>
  );
}

export function NiHoursPanel() {
  const { can } = usePermissions();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [sheet, setSheet] = useState<NiMonth>({ starts: defaultStarts(month), guards: [] });
  const [dirty, setDirty] = useState(false);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [ask, setAsk] = useState<{ title: string; text: string; run: () => void } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const saved = useQuery({
    queryKey: ["ni-month", month],
    queryFn: () => unwrap(getNiMonth({ data: { month } })),
    refetchOnWindowFocus: false,
  });
  const payroll = useQuery({
    queryKey: ["dashboard-payroll-hours", month],
    queryFn: () => unwrap(dashboardPayrollHours({ data: { month } })),
    enabled: can("payroll", "view"),
  });
  useEffect(() => {
    if (dirty) return;
    setSheet(
      saved.data
        ? { ...saved.data, guards: mergeByNi(saved.data.guards) }
        : { starts: defaultStarts(month), guards: [] },
    );
  }, [saved.data, month, dirty]);

  const edit = can("niHours", "edit") && saved.isSuccess;
  const canDelete = can("niHours", "delete") && saved.isSuccess;
  const ws = weeks(month, sheet.starts);
  const change = (next: NiMonth) => {
    setSheet(next);
    setDirty(true);
  };
  const patch = (key: string, p: Partial<Guard>) =>
    change({ ...sheet, guards: sheet.guards.map((g) => (g.key === key ? { ...g, ...p } : g)) });

  const calc = sheet.guards.map((g) => ({ g, work: work(g, ws), ni: alloc(g, ws) }));
  const weekWork = ws.map((_, i) => sum(calc.map((c) => c.work[i]!)));
  const weekNi = ws.map((_, i) => sum(calc.map((c) => c.ni[i]!)));
  const total = sum(weekWork);
  const received = sum(weekNi);
  const noneNi = sum(calc.filter((c) => c.g.mode === "none").map((c) => sum(c.work)));
  const pay = payroll.data?.month === month ? payroll.data : null;
  const used = pay?.totalHours ?? 0;
  const noNi = calc.filter((c) => !c.g.ni);
  // A guard counts as received once any NI hours are entered for the month.
  const pending = calc.filter((c) => sum(c.ni) <= 0);
  const pendingNone = pending.filter((c) => c.g.mode === "none").length;
  const pendingNoNi = pending.filter((c) => c.g.mode !== "none" && !c.g.ni).length;
  const shared = sharedNis(sheet.guards);
  const list = calc.filter((c) =>
    `${c.g.name} ${c.g.ni} ${c.g.note ?? ""}`.toLowerCase().includes(q.toLowerCase()),
  );
  // Never more than two pages for the whole month.
  const size = Math.max(50, Math.ceil(list.length / 2));

  async function upload(files: File[]) {
    try {
      const { guards, skipped } = await readSheets(files, month, sheet.guards);
      change({ ...sheet, guards });
      toast.success(`${guards.length} guards read, ${skipped} rows skipped. Press Save.`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't read the file.");
    }
  }
  async function save() {
    try {
      await unwrap(saveNiMonth({ data: { month, sheet } }));
      await saved.refetch();
      setDirty(false);
      toast.success("Saved.");
    } catch {
      toast.error("Couldn't save.");
    }
  }
  async function removeMonth() {
    try {
      await unwrap(deleteNiMonth({ data: { month } }));
      setSheet({ starts: defaultStarts(month), guards: [] });
      setDirty(false);
      await saved.refetch();
      toast.success("Month deleted.");
    } catch {
      toast.error("Couldn't delete.");
    }
  }
  const num = (value: number, onChange: (n: number) => void, off = false) => (
    <Input
      type="number"
      min={0}
      className="h-8 w-20"
      disabled={!edit || off}
      value={value || ""}
      onChange={(e) => onChange(Math.max(0, Number(e.target.value)))}
    />
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Input
          type="month"
          className="w-44"
          value={month}
          disabled={dirty}
          onChange={(e) => {
            if (e.target.value) {
              setMonth(e.target.value);
              setPage(0);
            }
          }}
        />
        {edit ? (
          <>
            <Button type="button" variant="outline" onClick={() => fileRef.current?.click()}>
              <Upload className="size-4" />
              Upload RSS + ESS
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx"
              multiple
              className="hidden"
              onChange={(e) => {
                void upload([...(e.target.files ?? [])]);
                e.target.value = "";
              }}
            />
          </>
        ) : null}
        <label className="text-sm">
          Week start days{" "}
          <Input
            key={`${month}:${sheet.starts}`}
            className="inline-block w-36"
            disabled={!edit}
            defaultValue={sheet.starts.join(", ")}
            onBlur={(e) => {
              const s = [...new Set([1, ...e.target.value.split(",").map(Number)])]
                .filter((n) => Number.isInteger(n) && n >= 1 && n <= weeks(month, [1])[0]!.to)
                .sort((a, b) => a - b)
                .slice(0, 6);
              if (String(s) !== String(sheet.starts)) change({ ...sheet, starts: s });
            }}
          />
        </label>
        <Button disabled={!dirty || !edit} onClick={() => void save()}>
          Save
        </Button>
        {dirty ? (
          <Button variant="outline" onClick={() => setDirty(false)}>
            Discard changes
          </Button>
        ) : null}
        {canDelete && saved.data ? (
          <Button
            variant="outline"
            onClick={() =>
              setAsk({
                title: `Delete all NI hours for ${month}?`,
                text: "Every guard, NI entry and comment for this month is removed. This cannot be undone.",
                run: () => void removeMonth(),
              })
            }
          >
            <Trash2 className="size-4" />
            Delete month
          </Button>
        ) : null}
      </div>
      {saved.isError ? <p className="text-sm text-destructive">Couldn't load this month.</p> : null}

      <div className="grid gap-3 sm:grid-cols-3">
        <SummaryCard label="Total guards" value={String(calc.length)} />
        <SummaryCard
          label="Guards who gave NI hours"
          value={String(calc.length - pending.length)}
          tone="success"
        />
        <SummaryCard
          label="Guards remaining"
          value={String(pending.length)}
          tone="warning"
          sublabel={`${pendingNone} None NI · ${pendingNoNi} without a valid NI`}
        />
      </div>

      <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
        <SummaryCard label="Total work hours" value={String(total)} />
        <SummaryCard label="NI hours received" value={String(received)} tone="success" />
        <SummaryCard
          label="NI hours not received"
          value={String(r2(total - received))}
          tone="warning"
          sublabel={`${noneNi} h from None NI guards`}
        />
        <SummaryCard
          label="Used in payroll"
          value={can("payroll", "view") ? String(used) : "—"}
          sublabel={
            can("payroll", "view")
              ? `${r2(received - used)} NI hours not used`
              : "Needs Payroll view access"
          }
        />
        <SummaryCard
          label="Remaining for cash"
          value={can("payroll", "view") ? String(r2(total - used)) : "—"}
        />
      </div>

      <Panel>
        <PanelHeader
          title="Weekly and monthly graph"
          description="Green is NI received, amber is not received"
        />
        {ws.map((w, i) => (
          <div key={w.from} className="flex items-end">
            <div className="min-w-0 flex-1">
              <Split
                label={`Week ${i + 1} (${w.from}–${w.to})`}
                done={weekNi[i]!}
                total={weekWork[i]!}
                names={["received", "not received"]}
              />
            </div>
            {canDelete && weekWork[i] ? (
              <Button
                variant="ghost"
                aria-label={`Delete week ${i + 1}`}
                onClick={() =>
                  setAsk({
                    title: `Delete week ${i + 1} (${w.from}–${w.to})?`,
                    text: "Its worked hours and NI entries are removed. Press Save afterwards to keep the change.",
                    run: () => change({ ...sheet, guards: removeWeek(sheet.guards, w, i) }),
                  })
                }
              >
                <Trash2 className="size-4" />
              </Button>
            ) : null}
          </div>
        ))}
        <div className="border-t border-border">
          <Split
            label="Whole month"
            done={received}
            total={total}
            names={["received", "not received"]}
          />
          {pay ? (
            <Split label="NI received" done={used} total={received} names={["used", "not used"]} />
          ) : null}
        </div>
      </Panel>
      <Panel>
        <PanelHeader
          title="Payroll breakdown"
          description={
            pay
              ? `${pay.totalHours} hours · ${formatMoney(pay.totalAmount)}`
              : "No payroll sheet available for this month."
          }
        />
        {pay?.companies
          .filter((c) => c.hours || c.amount)
          .map((c) => (
            <Bar
              key={c.id}
              label={c.name}
              value={c.hours}
              max={used}
              note={formatMoney(c.amount)}
            />
          ))}
      </Panel>

      <Panel>
        <PanelHeader
          title="Guards"
          description={`${calc.length} guards${noNi.length ? ` · ${noNi.length} without a valid NI (${sum(noNi.map((c) => sum(c.work)))} h)` : ""}`}
          actions={
            <Input
              placeholder="Name, NI or comment"
              value={q}
              onChange={(e) => {
                setQ(e.target.value);
                setPage(0);
              }}
            />
          }
        />
        <TableWrap>
          <table className="w-full whitespace-nowrap text-xs [&_td]:px-2 [&_td]:py-1 [&_th]:px-2 [&_th]:text-left">
            <thead>
              <tr>
                <th>Guard / NI</th>
                {ws.map((w, i) => (
                  <th key={w.from}>
                    Week {i + 1}
                    <br />
                    {w.from}–{w.to}
                  </th>
                ))}
                <th>Total NI</th>
                <th>Work done</th>
                <th>Non-NI</th>
                <th>Ref hours</th>
                <th>Reference / comment</th>
                <th>Working allow</th>
                <th>Option</th>
                <th>Delete</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(page * size, (page + 1) * size).map(({ g, work: wk, ni }) => {
                const t = sum(ni),
                  done = sum(wk),
                  off = !g.ni || g.mode !== "";
                return (
                  <tr key={g.key} className="border-t border-border">
                    <td>
                      {g.name}
                      <br />
                      <span className="text-muted-foreground">{g.ni || "No valid NI"}</span>
                      {shared.has(g.ni) ? (
                        <div className="text-destructive">Same NI used for another name</div>
                      ) : null}
                      {wk.some((h) => h > 168) ? (
                        <div className="text-destructive">Over 168 h in a week, check sheet</div>
                      ) : null}
                    </td>
                    {ws.map((w, i) => (
                      <td key={w.from}>
                        {num(
                          ni[i]!,
                          (n) => patch(g.key, { alloc: ni.map((v, j) => (j === i ? n : v)) }),
                          off,
                        )}
                        <div
                          className={ni[i]! > wk[i]! ? "text-destructive" : "text-muted-foreground"}
                        >
                          worked {wk[i]}
                        </div>
                      </td>
                    ))}
                    <td>{num(t, (n) => patch(g.key, { alloc: split(n, ws) }), off)}</td>
                    <td>{done}</td>
                    <td className={t > done ? "text-destructive" : ""}>{r2(done - t)}</td>
                    <td>{num(g.ref, (n) => patch(g.key, { ref: n }))}</td>
                    <td>
                      <Input
                        className="h-8 w-48"
                        maxLength={300}
                        disabled={!edit}
                        value={g.note ?? ""}
                        onChange={(e) => patch(g.key, { note: e.target.value })}
                      />
                    </td>
                    <td>{r2((t + g.ref) * 2)}</td>
                    <td>
                      <select
                        className="h-8 rounded border border-border bg-background"
                        disabled={!edit || !g.ni}
                        value={g.mode}
                        onChange={(e) => patch(g.key, { mode: e.target.value as Guard["mode"] })}
                      >
                        <option value="">Manual / Up to you</option>
                        <option value="all">All on NI</option>
                        <option value="none">None NI</option>
                      </select>
                    </td>
                    <td>
                      <Button
                        variant="ghost"
                        aria-label={`Delete ${g.name}`}
                        disabled={!canDelete}
                        onClick={() =>
                          setAsk({
                            title: `Delete ${g.name}?`,
                            text: "This guard is removed from this month. Press Save afterwards to keep the change.",
                            run: () =>
                              change({
                                ...sheet,
                                guards: sheet.guards.filter((x) => x.key !== g.key),
                              }),
                          })
                        }
                      >
                        <Trash2 className="size-4" />
                      </Button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableWrap>
        <div className="flex gap-2 p-3">
          <Button variant="outline" disabled={!page} onClick={() => setPage(page - 1)}>
            Previous
          </Button>
          <Button
            variant="outline"
            disabled={(page + 1) * size >= list.length}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      </Panel>
      <ConfirmDialog
        open={!!ask}
        onOpenChange={(v) => !v && setAsk(null)}
        title={ask?.title ?? ""}
        description={ask?.text ?? ""}
        confirmLabel="Delete"
        onConfirm={() => {
          ask?.run();
          setAsk(null);
        }}
      />
    </div>
  );
}
