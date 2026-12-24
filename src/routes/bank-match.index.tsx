import { AiDocumentDialog } from "@/components/app/AiDocumentDialog";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  Search,
  Trash2,
  Upload,
} from "@/lib/icons";
import { usePermissions } from "@/lib/ledger/permissions";
import { RequireView } from "@/components/app/RequireView";
import { EmptyState, Panel, PanelHeader, TableWrap } from "@/components/app/Panel";
import { FilterBar } from "@/components/app/FilterBar";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { SummaryCard } from "@/components/app/SummaryCard";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Pill } from "@/components/app/timesheets/badges";
import { MatchDialog } from "@/components/app/bankMatch/MatchDialog";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import {
  categorise,
  chooseInvoice,
  createCategory,
  deleteBankStatement,
  deleteCategory,
  editCategory,
  listBank,
  undoBankLine,
  uploadStatement,
} from "@/lib/actions/bankMatch";
import { formatDate, formatMoney } from "@/lib/ledger/calc";
import { monthShort } from "@/lib/holiday/sheet";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { StatementReview } from "@/components/app/bankMatch/StatementReview";
import { parseBankFile, type ParsedStatement } from "@/lib/bankMatch/parse";
import type { BankLine } from "@/lib/bankMatch/data";

export const Route = createFileRoute("/bank-match/")({
  head: () => ({
    meta: [
      { title: "Bank Match — LedgerFlow" },
      {
        name: "description",
        content: "Match the payments on your bank statement to your invoices.",
      },
    ],
  }),
  component: BankMatchPage,
});

const DOTS = ["#38bdf8", "#f472b6", "#34d399", "#fbbf24", "#a78bfa", "#fb923c"];

function BankMatchPage() {
  return (
    <RequireView module="payments">
      <BankMatchContent />
    </RequireView>
  );
}

const PAGE_SIZE = 50;

type View = "all" | "matched" | "unmatched" | "out" | "todo";

const sum = (list: BankLine[]) => list.reduce((s, l) => s + Math.round(l.amount * 100), 0) / 100;

const SELECT =
  "h-8 rounded-md border border-border bg-surface px-2 text-[12px] text-foreground focus:outline-hidden focus:ring-1 focus:ring-ring disabled:opacity-60";

function BankMatchContent() {
  const { can, ready } = usePermissions();
  const allowed = can("payments", "view") && can("invoices", "view");
  const canWrite = can("payments", "create");
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);

  const [aiOpen, setAiOpen] = useState(false);
  const [view, setView] = useState<View>("all");
  /** "all", "none" (uncategorised) or a category id */
  const [category, setCategory] = useState("all");
  const [month, setMonth] = useState("all");
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [newName, setNewName] = useState("");
  const [newFor, setNewFor] = useState<string[] | null>(null);
  const [lineName, setLineName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [choosing, setChoosing] = useState<BankLine | null>(null);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<{ file: string; list: string[] } | null>(null);
  const [pendingStatement, setPendingStatement] = useState<ParsedStatement | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; name: string } | null>(null);

  const listQ = useQuery({
    queryKey: ["bankMatch", "list"],
    queryFn: () => unwrap(listBank()),
    enabled: ready && allowed,
  });
  const data = listQ.data;
  const refresh = () => qc.invalidateQueries({ queryKey: ["bankMatch"] });
  // A changed filter starts again at page 1 with nothing ticked.
  useEffect(() => {
    setPage(1);
    setSelected(new Set());
  }, [view, category, month, q]);

  if (!ready) return null;
  if (!allowed) {
    return (
      <Panel>
        <EmptyState
          title="You don't have access to this"
          description="Bank Match shows invoice amounts, so you need Payments and Invoices access."
        />
      </Panel>
    );
  }

  const all = data?.lines ?? [];
  const categories = data?.categories ?? [];
  const invoiceOf = new Map((data?.invoices ?? []).map((i) => [i.id, i]));
  const months = [...new Set(all.map((l) => l.date.slice(0, 7)))].sort().reverse();
  const inMonth = month === "all" ? all : all.filter((l) => l.date.startsWith(month));
  const moneyIn = inMonth.filter((l) => l.amount > 0);
  const moneyOut = inMonth.filter((l) => l.amount < 0);
  const matched = moneyIn.filter((l) => l.matched);
  const unmatched = moneyIn.filter((l) => !l.matched);
  // Neither matched to an invoice nor given a category: these still need a person.
  const needsCategory = (l: BankLine) => !l.categoryId && !l.matched;
  const todo = inMonth.filter(needsCategory);
  const needle = q.trim().toLowerCase();
  const filtered = {
    all: inMonth,
    matched,
    unmatched,
    out: moneyOut,
    todo,
  }[view].filter(
    (l) =>
      (category === "all" || (l.categoryId ?? "none") === category) &&
      (!needle || l.description.toLowerCase().includes(needle)),
  );
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const rows = filtered.slice(
    (Math.min(page, pages) - 1) * PAGE_SIZE,
    Math.min(page, pages) * PAGE_SIZE,
  );
  const totals = [...categories, { id: "none", name: "Uncategorised" }].map((c) => {
    const own = inMonth.filter((l) => (l.categoryId ?? "none") === c.id);
    return {
      ...c,
      count: own.length,
      in: sum(own.filter((l) => l.amount > 0)),
      out: -sum(own.filter((l) => l.amount < 0)),
    };
  });

  async function run<T>(fn: () => Promise<T>, fallback: string): Promise<T | null> {
    if (busy) return null;
    setBusy(true);
    try {
      return await fn();
    } catch (err) {
      toast.error(errorMessage(err, fallback));
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function onFile(file: File) {
    await run(async () => {
      const parsed = await parseBankFile(file);
      if (parsed.problems.length > 0) {
        setProblems({ file: file.name, list: parsed.problems.slice(0, 8) });
        return;
      }
      if (parsed.lines.length === 0) {
        setProblems({ file: file.name, list: ["No transactions were found in this file."] });
        return;
      }
      if (/\.(pdf|docx)$/i.test(file.name)) {
        setPendingStatement(parsed);
        return;
      }
      await saveStatement(parsed);
    }, "The statement could not be uploaded.");
  }

  async function saveStatement(parsed: ParsedStatement) {
    const res = await unwrap(
      uploadStatement({
        data: {
          fileName: parsed.fileName,
          fileHash: parsed.fileHash,
          skippedOut: parsed.skippedOut,
          lines: parsed.lines,
        },
      }),
    );
    toast.success(
      `${res.added} new line${res.added === 1 ? "" : "s"} added${res.alreadyThere ? `, ${res.alreadyThere} already there` : ""}.`,
    );
    await refresh();
    setPendingStatement(null);
  }

  const assign = (lineIds: string[], categoryId: string) =>
    run(async () => {
      await unwrap(
        categorise({ data: { lineIds, categoryId: categoryId === "none" ? null : categoryId } }),
      );
      setSelected(new Set());
      await refresh();
    }, "The category could not be saved.");

  const saveName = () =>
    run(async () => {
      const name = editing?.name.trim();
      if (!editing || !name) return;
      await unwrap(editCategory({ data: { id: editing.id, name } }));
      setEditing(null);
      await refresh();
    }, "The category could not be renamed.");

  const addCategory = () =>
    run(async () => {
      const name = newName.trim();
      if (!name) return;
      await unwrap(createCategory({ data: { name } }));
      setNewName("");
      await refresh();
    }, "The category could not be created.");

  const choose = (lineId: string, invoiceIds: string[]) =>
    run(async () => {
      await unwrap(chooseInvoice({ data: { lineId, invoiceIds } }));
      setChoosing(null);
      await refresh();
    }, "The choice could not be saved.");

  const toggleView = (v: View) => setView(view === v ? "all" : v);
  const allTicked = rows.length > 0 && rows.every((l) => selected.has(l.id));
  async function addAndAssign() {
    if (!newFor || !lineName.trim()) return;
    const made = await run(
      () => unwrap(createCategory({ data: { name: lineName.trim() } })),
      "The category could not be added.",
    );
    if (!made) return;
    await assign(newFor, made.id);
    await refresh();
    setNewFor(null);
    setLineName("");
  }

  const options = (
    <>
      <option value="none">Uncategorised</option>
      {categories.map((c) => (
        <option key={c.id} value={c.id}>
          {c.name}
        </option>
      ))}
    </>
  );

  return (
    <div className="space-y-5">
      <AiDocumentDialog
        kind="bank"
        open={aiOpen}
        onOpenChange={setAiOpen}
        onReviewed={async (doc) => {
          if (doc.kind === "bank") await saveStatement(doc.parsed);
        }}
      />
      {pendingStatement ? (
        <StatementReview
          key={pendingStatement.fileHash}
          statement={pendingStatement}
          busy={busy}
          onCancel={() => setPendingStatement(null)}
          onConfirm={() =>
            void run(
              () => saveStatement(pendingStatement),
              "The reviewed statement could not be uploaded.",
            )
          }
        />
      ) : null}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-foreground">Bank Match</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Upload your bank statement to check which payments match your invoices and to sort every
            transaction into your own categories. Nothing changes in invoices or payments.
          </p>
        </div>
        {canWrite ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" asChild>
              <a href="/samples/ess-bank-statement-sample.xlsx" download>
                <Download className="size-4" /> ESS sample format
              </a>
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setAiOpen(true)}>
              Read photo / scanned PDF with AI
            </Button>
            <Button disabled={busy} onClick={() => fileRef.current?.click()}>
              <Upload className="size-4" /> Upload bank statement
            </Button>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.xlsx,.pdf,.docx"
              className="sr-only"
              aria-label="Choose a bank statement file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void onFile(f);
              }}
            />
          </div>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <SummaryCard
          label="Money in"
          value={formatMoney(sum(moneyIn))}
          sublabel={`${moneyIn.length} transactions`}
        />
        <SummaryCard
          label="Money out"
          value={formatMoney(-sum(moneyOut))}
          sublabel={`${moneyOut.length} transactions`}
          tone="danger"
          active={view === "out"}
          onClick={() => toggleView("out")}
        />
        <SummaryCard
          label="Matched to invoices"
          value={formatMoney(sum(matched))}
          sublabel={`${matched.length} payments`}
          icon={CheckCircle2}
          tone="success"
          active={view === "matched"}
          onClick={() => toggleView("matched")}
        />
        <SummaryCard
          label="Not matched"
          value={formatMoney(sum(unmatched))}
          sublabel={`${unmatched.length} payments to check`}
          icon={AlertTriangle}
          tone="warning"
          active={view === "unmatched"}
          onClick={() => toggleView("unmatched")}
        />
      </div>

      <Panel>
        <PanelHeader
          title="Categories"
          description="Press a box to see its lines. Press it again to show all."
        />
        <div className="grid grid-cols-1 gap-3 px-4 pt-4 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-5">
          {totals.map((c, i) => (
            <div
              key={c.id}
              className={`overflow-hidden rounded-xl border transition hover:-translate-y-0.5 hover:shadow-md ${category === c.id ? "border-primary bg-info-soft ring-1 ring-primary" : "border-border bg-surface"}`}
            >
              <div
                className="h-1"
                style={{ background: c.id === "none" ? "#94a3b8" : DOTS[i % DOTS.length] }}
              />
              <button
                type="button"
                aria-pressed={category === c.id}
                onClick={() => setCategory(category === c.id ? "all" : c.id)}
                className="w-full px-3.5 pt-3 pb-2 text-left text-foreground"
              >
                <span className="flex items-center justify-between gap-2 text-[12px] font-medium">
                  <span className="truncate">{c.name}</span>
                  <span className="rounded-full border border-border px-2 text-muted-foreground">
                    {c.count}
                  </span>
                </span>
                <span className="num mt-1.5 block text-lg font-semibold">{formatMoney(c.out)}</span>
                <span className="num block text-[12px] text-muted-foreground">
                  Money out{c.in > 0 ? ` · in ${formatMoney(c.in)}` : ""}
                </span>
              </button>
              <div className="flex h-8 items-center justify-end gap-3 px-3.5 pb-1 text-[12px] text-muted-foreground">
                {c.id !== "none" && canWrite ? (
                  <button
                    type="button"
                    className="hover:text-foreground"
                    onClick={() => setEditing({ id: c.id, name: c.name })}
                  >
                    Edit
                  </button>
                ) : null}
                {c.id !== "none" && can("payments", "delete") ? (
                  <button
                    type="button"
                    aria-label={`Delete category ${c.name}`}
                    disabled={busy}
                    className="self-stretch px-2 text-muted-foreground hover:text-destructive"
                    onClick={() => {
                      if (!window.confirm(`Delete "${c.name}"? Its lines become uncategorised.`))
                        return;
                      setCategory("all");
                      void run(async () => {
                        await unwrap(deleteCategory({ data: { id: c.id } }));
                        await refresh();
                      }, "The category could not be deleted.");
                    }}
                  >
                    <Trash2 className="size-3.5" />
                  </button>
                ) : null}
              </div>
            </div>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-2 px-4 py-3">
          {editing ? (
            <span className="flex items-center gap-2">
              <Input
                autoFocus
                value={editing.name}
                maxLength={40}
                aria-label="Category name"
                className="h-9 w-52"
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void saveName();
                  if (e.key === "Escape") setEditing(null);
                }}
              />
              <Button
                size="sm"
                disabled={busy || !editing.name.trim()}
                onClick={() => void saveName()}
              >
                Save name
              </Button>
              <Button size="sm" variant="outline" onClick={() => setEditing(null)}>
                Cancel
              </Button>
            </span>
          ) : null}
          {canWrite ? (
            <span className="flex items-center gap-2">
              <Input
                value={newName}
                maxLength={40}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void addCategory()}
                placeholder="New category, e.g. HMRC"
                aria-label="New category name"
                className="h-9 w-52"
              />
              <Button
                size="sm"
                variant="outline"
                disabled={busy || !newName.trim()}
                onClick={() => void addCategory()}
              >
                Add category
              </Button>
            </span>
          ) : null}
        </div>
      </Panel>

      {todo.length > 0 && view !== "todo" ? (
        <button
          type="button"
          onClick={() => setView("todo")}
          className="w-full rounded-lg border border-warning/40 bg-warning-soft px-4 py-2.5 text-left text-[13px] text-foreground"
        >
          {todo.length} transactions need a category. Press to see them.
        </button>
      ) : null}

      <Panel>
        <PanelHeader
          title="Bank lines"
          description={`${filtered.length} shown`}
          actions={
            <FilterBar inline>
              <select
                className={SELECT}
                value={month}
                onChange={(e) => setMonth(e.target.value)}
                aria-label="Month"
              >
                <option value="all">All months</option>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthShort(m)}
                  </option>
                ))}
              </select>
              <select
                className={SELECT}
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                aria-label="Category filter"
              >
                <option value="all">All categories</option>
                {options}
              </select>
              <select
                className={SELECT}
                value={view}
                onChange={(e) => setView(e.target.value as View)}
                aria-label="Match status"
              >
                <option value="all">All lines</option>
                <option value="matched">Matched</option>
                <option value="unmatched">Not matched</option>
                <option value="out">Money out</option>
                <option value="todo">Needs a category</option>
              </select>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search the bank text"
                  className="h-9 w-52 pl-8"
                />
              </div>
            </FilterBar>
          }
        />
        {newFor ? (
          <form
            className="flex flex-wrap items-center gap-2 border-b border-border bg-info-soft px-4 py-2 text-[13px] text-foreground"
            onSubmit={(e) => {
              e.preventDefault();
              void addAndAssign();
            }}
          >
            <span>New category for this line:</span>
            <Input
              autoFocus
              value={lineName}
              maxLength={40}
              aria-label="New category for this line"
              className="h-9 w-52"
              onChange={(e) => setLineName(e.target.value)}
            />
            <Button size="sm" type="submit" disabled={busy || !lineName.trim()}>
              Add and assign
            </Button>
            <Button size="sm" type="button" variant="outline" onClick={() => setNewFor(null)}>
              Cancel
            </Button>
          </form>
        ) : null}
        {canWrite && selected.size > 0 ? (
          <div className="flex flex-wrap items-center gap-3 border-b border-border bg-info-soft px-4 py-2 text-[13px] text-foreground">
            <span>{selected.size} selected</span>
            <select
              className={SELECT}
              value=""
              disabled={busy}
              aria-label="Set category for selected lines"
              onChange={(e) => e.target.value && void assign([...selected], e.target.value)}
            >
              <option value="">Set category…</option>
              {options}
            </select>
            {filtered.length > selected.size && filtered.length <= 1000 ? (
              <Button
                size="sm"
                variant="outline"
                onClick={() => setSelected(new Set(filtered.map((l) => l.id)))}
              >
                Select all {filtered.length}
              </Button>
            ) : null}
            <Button size="sm" variant="outline" onClick={() => setSelected(new Set())}>
              Clear
            </Button>
          </div>
        ) : null}
        {listQ.isError ? (
          <EmptyState
            title="The bank lines could not be loaded"
            description={errorMessage(
              listQ.error,
              "Check that bank-categories-migration.sql has been run.",
            )}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            title={listQ.isLoading ? "Loading..." : "No bank lines here"}
            description={listQ.isLoading ? "" : "Change the filter or upload a statement."}
          />
        ) : (
          <TableWrap>
            <Table className="min-w-[1080px]">
              <THead>
                <TR>
                  {canWrite ? (
                    <TH>
                      <input
                        type="checkbox"
                        aria-label="Select this page"
                        checked={allTicked}
                        onChange={() =>
                          setSelected(new Set(allTicked ? [] : rows.map((l) => l.id)))
                        }
                      />
                    </TH>
                  ) : null}
                  <TH>Date</TH>
                  <TH>Bank text</TH>
                  <TH align="right">Amount</TH>
                  <TH>Invoice</TH>
                  <TH>Match</TH>
                  <TH>Category</TH>
                </TR>
              </THead>
              <TBody>
                {rows.map((l) => {
                  const linked = (
                    l.invoiceIds?.length ? l.invoiceIds : l.invoiceId ? [l.invoiceId] : []
                  ).flatMap((id) => invoiceOf.get(id) ?? []);
                  return (
                    <TR key={l.id} className={needsCategory(l) ? "bg-warning-soft" : ""}>
                      {canWrite ? (
                        <TD>
                          <input
                            type="checkbox"
                            aria-label={`Select ${l.description}, ${formatMoney(l.amount)}`}
                            checked={selected.has(l.id)}
                            onChange={() => {
                              const next = new Set(selected);
                              if (!next.delete(l.id)) next.add(l.id);
                              setSelected(next);
                            }}
                          />
                        </TD>
                      ) : null}
                      <TD className="whitespace-nowrap">{formatDate(l.date)}</TD>
                      <TD className="max-w-[260px]">
                        <span className="line-clamp-2 font-medium">{l.description}</span>
                      </TD>
                      <TD align="right" mono>
                        {formatMoney(l.amount)}
                      </TD>
                      <TD className="max-w-[320px]">
                        {linked.map((inv) => (
                          <span key={inv.id} className="block font-medium">
                            {inv.number}, {inv.client}
                          </span>
                        ))}
                        <span className="block text-xs text-muted-foreground">{l.reason}</span>
                        {canWrite && l.amount > 0 ? (
                          <span className="mt-1 flex gap-3 text-xs">
                            {l.recorded ? (
                              can("payments", "delete") ? (
                                <button
                                  type="button"
                                  disabled={busy}
                                  className="text-primary hover:underline"
                                  onClick={() =>
                                    void run(async () => {
                                      await unwrap(undoBankLine({ data: { lineId: l.id } }));
                                      toast.success("The recorded payment was removed.");
                                      await Promise.all([
                                        refresh(),
                                        qc.invalidateQueries({ queryKey: ["invoices"] }),
                                        qc.invalidateQueries({ queryKey: ["payments"] }),
                                      ]);
                                    }, "This could not be undone.")
                                  }
                                >
                                  Undo payment
                                </button>
                              ) : null
                            ) : (
                              <>
                                <button
                                  type="button"
                                  className="text-primary hover:underline"
                                  onClick={() => setChoosing(l)}
                                >
                                  {l.matched ? "Change" : "Choose invoice"}
                                </button>
                                {l.reason.startsWith("Chosen by you.") ? (
                                  <button
                                    type="button"
                                    className="text-primary hover:underline"
                                    onClick={() => void choose(l.id, [])}
                                  >
                                    Remove
                                  </button>
                                ) : null}
                              </>
                            )}
                          </span>
                        ) : null}
                      </TD>
                      <TD>
                        {l.amount > 0 ? (
                          <Pill tone={l.matched ? "good" : "warn"}>
                            {l.matched ? "Matched" : "Not matched"}
                          </Pill>
                        ) : (
                          <Pill tone="mute">Money out</Pill>
                        )}
                      </TD>
                      <TD>
                        <select
                          className={`${SELECT} w-40`}
                          value={l.categoryId ?? "none"}
                          disabled={!canWrite || busy}
                          aria-label={`Category, ${l.description}`}
                          onChange={(e) => {
                            if (e.target.value === "new") setNewFor([l.id]);
                            else void assign([l.id], e.target.value);
                          }}
                        >
                          {options}
                          <option value="new">+ New category…</option>
                        </select>
                      </TD>
                    </TR>
                  );
                })}
              </TBody>
            </Table>
          </TableWrap>
        )}
        {filtered.length > PAGE_SIZE ? (
          <div className="flex items-center justify-between border-t border-border px-4 py-3 text-[13px] text-muted-foreground">
            <span>
              Page {Math.min(page, pages)} of {pages}
            </span>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                <ChevronLeft className="size-4" /> Previous
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={page >= pages}
                onClick={() => setPage(page + 1)}
              >
                Next <ChevronRight className="size-4" />
              </Button>
            </div>
          </div>
        ) : null}
      </Panel>

      {data && data.statements.length > 0 ? (
        <Panel>
          <PanelHeader title="Uploaded statements" description="The latest 30 uploads" />
          <TableWrap>
            <Table className="min-w-[720px]">
              <THead>
                <TR>
                  <TH>File</TH>
                  <TH>Uploaded</TH>
                  <TH align="right">Lines</TH>
                  <TH align="right">Recorded</TH>
                  <TH align="right">Action</TH>
                </TR>
              </THead>
              <TBody>
                {data.statements.map((s) => (
                  <TR key={s.id}>
                    <TD className="font-medium">{s.fileName}</TD>
                    <TD>
                      {formatDate(s.uploadedAt.slice(0, 10))}, {s.uploadedBy}
                    </TD>
                    <TD align="right" mono>
                      {s.lineCount}
                    </TD>
                    <TD align="right" mono>
                      {s.confirmed}
                    </TD>
                    <TD align="right">
                      {can("payments", "delete") ? (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy || s.confirmed > 0}
                          title={
                            s.confirmed > 0
                              ? "Undo the recorded payments first"
                              : "Delete this upload"
                          }
                          onClick={() => setDeleting({ id: s.id, name: s.fileName })}
                        >
                          <Trash2 className="size-4" /> Delete
                        </Button>
                      ) : null}
                    </TD>
                  </TR>
                ))}
              </TBody>
            </Table>
          </TableWrap>
        </Panel>
      ) : null}

      <MatchDialog
        key={choosing?.id ?? "closed"}
        line={choosing}
        invoices={data?.invoices ?? []}
        busy={busy}
        onClose={() => setChoosing(null)}
        onChoose={(invoiceIds) => choosing && void choose(choosing.id, invoiceIds)}
      />

      <Dialog open={problems !== null} onOpenChange={(o) => (o ? undefined : setProblems(null))}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>This statement was not uploaded</DialogTitle>
            <DialogDescription>
              {problems?.file}. Nothing was added, so no payment can go missing. Fix the file and
              upload it again.
            </DialogDescription>
          </DialogHeader>
          <ul className="list-disc space-y-1 pl-5 text-[13px] text-foreground">
            {problems?.list.map((p) => (
              <li key={p}>{p}</li>
            ))}
          </ul>
          <DialogFooter>
            <Button onClick={() => setProblems(null)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(o) => (o ? undefined : setDeleting(null))}
        title="Delete this upload?"
        description={`${deleting?.name ?? ""}: its lines, with their categories, are removed. You can upload the file again later.`}
        confirmLabel="Delete"
        onConfirm={() => {
          const d = deleting;
          setDeleting(null);
          if (!d) return;
          void run(async () => {
            await unwrap(deleteBankStatement({ data: { id: d.id } }));
            toast.success("Upload deleted.");
            await refresh();
          }, "The upload could not be deleted.");
        }}
      />
    </div>
  );
}
