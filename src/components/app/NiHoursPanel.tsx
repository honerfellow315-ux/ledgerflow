import { useEffect, useRef, useState } from "react";
import { Upload } from "@/lib/icons";
import { useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { getNiMonth, saveNiMonth } from "@/lib/actions/niHours";
import { dashboardPayrollHours } from "@/lib/actions/dashboardPayroll";
import { unwrap } from "@/lib/unwrap";
import { usePermissions } from "@/lib/ledger/permissions";
import { formatMoney } from "@/lib/ledger/calc";
import { alloc, defaultStarts, r2, readSheets, split, sum, weeks, work } from "@/lib/niHours/calc";
import type { Guard, NiMonth } from "@/lib/niHours/calc";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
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

export function NiHoursPanel() {
  const { can } = usePermissions();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [sheet, setSheet] = useState<NiMonth>({ starts: defaultStarts(month), guards: [] });
  const [dirty, setDirty] = useState(false);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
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
    setSheet(saved.data ?? { starts: defaultStarts(month), guards: [] });
  }, [saved.data, month, dirty]);

  const edit = can("hours", "edit") && saved.isSuccess;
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
  const list = calc.filter((c) => `${c.g.name} ${c.g.ni}`.toLowerCase().includes(q.toLowerCase()));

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
      </div>
      {saved.isError ? <p className="text-sm text-destructive">Couldn't load this month.</p> : null}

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
          value={String(used)}
          sublabel={`${r2(received - used)} NI hours not used`}
        />
        <SummaryCard label="Remaining for cash" value={String(r2(total - used))} />
      </div>

      <Panel>
        <PanelHeader title="Weekly NI hours" description="NI received out of total work hours" />
        {ws.map((w, i) => (
          <Bar
            key={w.from}
            label={`Week ${i + 1} (${w.from}–${w.to})`}
            value={weekNi[i]!}
            max={weekWork[i]!}
            note={`of ${weekWork[i]}`}
          />
        ))}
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
              placeholder="Name or NI"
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
                <th>Working allow</th>
                <th>Option</th>
              </tr>
            </thead>
            <tbody>
              {list.slice(page * 50, page * 50 + 50).map(({ g, work: wk, ni }) => {
                const t = sum(ni),
                  done = sum(wk),
                  off = !g.ni || g.mode !== "";
                return (
                  <tr key={g.key} className="border-t border-border">
                    <td>
                      {g.name}
                      <br />
                      <span className="text-muted-foreground">{g.ni || "No valid NI"}</span>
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
            disabled={(page + 1) * 50 >= list.length}
            onClick={() => setPage(page + 1)}
          >
            Next
          </Button>
        </div>
      </Panel>
    </div>
  );
}