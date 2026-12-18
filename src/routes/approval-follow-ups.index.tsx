import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  FileText,
  Hourglass,
  Search,
} from "@/lib/icons";
import { usePermissions } from "@/lib/ledger/permissions";
import { RequireView } from "@/components/app/RequireView";
import { EmptyState, Panel, PanelHeader, TableWrap } from "@/components/app/Panel";
import { FilterBar } from "@/components/app/FilterBar";
import { Table, TBody, TD, TH, THead, TR } from "@/components/app/DataTable";
import { SummaryCard } from "@/components/app/SummaryCard";
import { MonthFilter } from "@/components/app/MonthFilter";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Pill } from "@/components/app/timesheets/badges";
import {
  ApprovalInvoiceDetailDialog,
  LogApprovalFollowUpDialog,
  type ApprovalFollowUpInput,
} from "@/components/app/followUps/ApprovalFollowUpDialogs";
import {
  listApprovalFollowUps,
  logApprovalFollowUp,
  type ApprovalFilter,
  type ApprovalStatusFilter,
} from "@/lib/actions/approvalFollowUps";
import { formatDate, formatMoney } from "@/lib/ledger/calc";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { cn } from "@/lib/utils";
import { WAIT_BUCKETS, waitTone, type ApprovalRow } from "@/lib/approvalFollowUps/data";

export const Route = createFileRoute("/approval-follow-ups/")({
  head: () => ({
    meta: [
      { title: "Approval Follow-ups — LedgerFlow" },
      {
        name: "description",
        content: "Every invoice, approved or not, with its own follow-up.",
      },
    ],
  }),
  component: ApprovalFollowUpsPage,
});

function ApprovalFollowUpsPage() {
  return (
    <RequireView module="followUps">
      <ApprovalFollowUpsContent />
    </RequireView>
  );
}

const PAGE_SIZE = 50;

function ApprovalFollowUpsContent() {
  const { can, ready } = usePermissions();
  const allowed = can("followUps", "view") && can("invoices", "view");
  const canLog = can("followUps", "create");
  const qc = useQueryClient();

  const [filter, setFilter] = useState<ApprovalFilter>("all");
  const [status, setStatus] = useState<ApprovalStatusFilter>("all");
  const [companyId, setCompanyId] = useState<string | null>(null);
  const [clientId, setClientId] = useState<string | null>(null);
  const [fromDate, setFromDate] = useState("");
  const [toDate, setToDate] = useState("");
  const [q, setQ] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<ApprovalRow | null>(null);
  const [logging, setLogging] = useState<ApprovalRow | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(q.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const listQ = useQuery({
    queryKey: [
      "approvalFollowUps",
      "list",
      filter,
      status,
      companyId,
      clientId,
      fromDate,
      toDate,
      search,
      page,
    ],
    queryFn: () =>
      unwrap(
        listApprovalFollowUps({
          data: {
            filter,
            status,
            companyId,
            clientId,
            dateFrom: fromDate,
            dateTo: toDate,
            search,
            page,
            pageSize: PAGE_SIZE,
          },
        }),
      ),
    enabled: ready && allowed,
    placeholderData: keepPreviousData,
  });
  const data = listQ.data;
  const rows = data?.rows ?? [];
  const sum = data?.summary;
  const total = data?.total ?? 0;
  const companyOptions = data?.options.companies ?? [];
  // Only the clients of the chosen company are offered.
  const clientOptions = (data?.options.clients ?? []).filter(
    (c) => !companyId || c.companyId === companyId,
  );
  const scopeLabel = clientId
    ? (clientOptions.find((c) => c.id === clientId)?.name ?? "Selected client")
    : companyId
      ? (companyOptions.find((c) => c.id === companyId)?.name ?? "Selected company")
      : "All companies";
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  if (!ready) return null;
  if (!allowed) {
    return (
      <Panel>
        <EmptyState
          title="You don't have access to this"
          description="Approval Follow-ups show invoice amounts, so you need Follow-ups and Invoices access."
        />
      </Panel>
    );
  }

  async function save(c: ApprovalRow, input: ApprovalFollowUpInput) {
    if (busy) return;
    setBusy(true);
    try {
      await unwrap(logApprovalFollowUp({ data: { invoiceId: c.id, ...input } }));
      toast.success("Follow-up saved.");
      setLogging(null);
      await qc.invalidateQueries({ queryKey: ["approvalFollowUps"] });
    } catch (err) {
      toast.error(errorMessage(err, "The follow-up could not be saved."));
    } finally {
      setBusy(false);
    }
  }

  const bucketMax = Math.max(1, ...(sum?.buckets ?? [0]));
  const totalInvoices = (sum?.approved.count ?? 0) + (sum?.unapproved.count ?? 0);
  const approvedPct =
    totalInvoices === 0 ? 0 : Math.round(((sum?.approved.count ?? 0) / totalInvoices) * 100);
  const pick = (key: Exclude<ApprovalFilter, "all">) => {
    setFilter(filter === key ? "all" : key);
    setPage(1);
  };
  const card = (
    label: string,
    value: number,
    sub: string,
    key: Exclude<ApprovalFilter, "all">,
    tone: "warning" | "success" | "danger" | "default",
  ) => (
    <SummaryCard
      label={label}
      value={String(value)}
      sublabel={sub}
      tone={tone}
      active={filter === key}
      onClick={() => pick(key)}
    />
  );

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-foreground">Approval Follow-ups</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Every invoice is listed here on its own, approved or not. Chase the client for each
          invoice and note every chase. Nothing is emailed from here.
        </p>
      </div>

      <FilterBar inline>
        <Select
          value={companyId ?? "all"}
          onValueChange={(v) => {
            setCompanyId(v === "all" ? null : v);
            setClientId(null); // the old client may belong to another company
            setPage(1);
          }}
        >
          <SelectTrigger className="h-8 w-48 text-[13px]" aria-label="Company">
            <SelectValue placeholder="Company" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All companies</SelectItem>
            {companyOptions.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select
          value={clientId ?? "all"}
          onValueChange={(v) => {
            setClientId(v === "all" ? null : v);
            setPage(1);
          }}
        >
          <SelectTrigger className="h-8 w-56 text-[13px]" aria-label="Client">
            <SelectValue placeholder="Client" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All clients</SelectItem>
            {clientOptions.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="text-xs text-muted-foreground">
          Showing: <span className="font-medium text-foreground">{scopeLabel}</span>
        </span>
      </FilterBar>

      <div
        aria-busy={listQ.isPlaceholderData}
        className={cn("space-y-5", listQ.isPlaceholderData && "opacity-60 transition-opacity")}
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <SummaryCard
            label="Approved invoices"
            value={String(sum?.approved.count ?? 0)}
            sublabel={`${formatMoney(sum?.approved.amount ?? 0)} in total (${approvedPct}% of all invoices)`}
            icon={CheckCircle2}
            tone="success"
          />
          <SummaryCard
            label="Unapproved invoices"
            value={String(sum?.unapproved.count ?? 0)}
            sublabel={`${formatMoney(sum?.unapproved.amount ?? 0)} in total, ${sum?.clients ?? 0} ${sum?.clients === 1 ? "client" : "clients"}`}
            icon={Hourglass}
            tone={sum?.unapproved.count ? "warning" : "success"}
          />
        </div>

        <div className="grid gap-3 sm:grid-cols-3">
          {card(
            "Follow-up due",
            sum?.due ?? 0,
            "Today or already late",
            "due",
            sum?.due ? "warning" : "success",
          )}
          {card("Promised", sum?.promised ?? 0, "Gave a date", "promised", "default")}
          {card(
            "Never chased",
            sum?.never ?? 0,
            "No contact logged on the invoice",
            "never",
            sum?.never ? "warning" : "success",
          )}
        </div>

        <Panel>
          <PanelHeader
            title="How long are they waiting?"
            description="Unapproved amount by invoice age"
          />
          <div className="grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-4">
            {WAIT_BUCKETS.map((b, i) => (
              <div key={b.label} className="rounded-lg border border-border px-3 py-2.5">
                <p className="text-xs text-muted-foreground">{b.label}</p>
                <p className="num mt-0.5 text-base font-semibold text-foreground">
                  {formatMoney(sum?.buckets[i] ?? 0)}
                </p>
                <div className="mt-2 h-1.5 rounded-full bg-muted" aria-hidden="true">
                  <div
                    className={
                      i >= 2 ? "h-1.5 rounded-full bg-destructive" : "h-1.5 rounded-full bg-warning"
                    }
                    style={{ width: `${Math.round(((sum?.buckets[i] ?? 0) / bucketMax) * 100)}%` }}
                  />
                </div>
              </div>
            ))}
          </div>
        </Panel>
      </div>

      <Panel>
        <PanelHeader
          title="Invoices"
          description={`${total} of ${totalInvoices} shown`}
          actions={
            <FilterBar inline>
              <div className="relative">
                <Search className="pointer-events-none absolute left-2.5 top-2.5 size-3.5 text-muted-foreground" />
                <Input
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search client or invoice"
                  className="h-9 w-44 pl-8"
                />
              </div>
              <Select
                value={status}
                onValueChange={(v) => {
                  setStatus(v as ApprovalStatusFilter);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-8 w-36 text-[13px]" aria-label="Approval status">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All invoices</SelectItem>
                  <SelectItem value="unapproved">Unapproved</SelectItem>
                  <SelectItem value="approved">Approved</SelectItem>
                </SelectContent>
              </Select>
              <MonthFilter
                from={fromDate}
                to={toDate}
                onChange={(a, b) => {
                  setFromDate(a);
                  setToDate(b);
                  setPage(1);
                }}
              />
              {filter !== "all" ||
              status !== "all" ||
              companyId ||
              clientId ||
              fromDate ||
              toDate ||
              q ? (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setFilter("all");
                    setStatus("all");
                    setCompanyId(null);
                    setClientId(null);
                    setFromDate("");
                    setToDate("");
                    setQ("");
                    setPage(1);
                  }}
                >
                  Clear
                </Button>
              ) : null}
            </FilterBar>
          }
        />
        {listQ.isLoading ? (
          <p className="px-4 py-6 text-sm text-muted-foreground">Loading…</p>
        ) : listQ.isError ? (
          <EmptyState
            title="The list could not be loaded"
            description={errorMessage(listQ.error, "Please try again.")}
          />
        ) : rows.length === 0 ? (
          <EmptyState
            title={totalInvoices === 0 ? "No invoices yet" : "No invoices here"}
            description={
              totalInvoices === 0
                ? "Invoices show up here as soon as they are created."
                : "Change the filter or search."
            }
          />
        ) : (
          <>
            <TableWrap>
              <Table className="min-w-[1280px]">
                <THead>
                  <TR>
                    <TH>Client</TH>
                    <TH>Invoice</TH>
                    <TH>Invoice date</TH>
                    <TH>Approval</TH>
                    <TH align="right">Total</TH>
                    <TH>Waiting</TH>
                    <TH>Last contact</TH>
                    <TH>Follow up</TH>
                    <TH>Promised</TH>
                    <TH align="right">Action</TH>
                  </TR>
                </THead>
                <TBody>
                  {rows.map((c) => (
                    <TR key={c.id} onClick={() => setDetail(c)}>
                      <TD className="font-medium">{c.client}</TD>
                      <TD className="font-medium">{c.number}</TD>
                      <TD>{formatDate(c.invoiceDate)}</TD>
                      <TD>
                        {c.approved ? (
                          <Pill tone="good">Approved</Pill>
                        ) : (
                          <Pill tone="warn">Unapproved</Pill>
                        )}
                      </TD>
                      <TD align="right" mono>
                        {formatMoney(c.total)}
                      </TD>
                      <TD>
                        {c.approved ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <Pill tone={waitTone(c.daysWaiting)}>{c.daysWaiting} days</Pill>
                        )}
                      </TD>
                      <TD className="max-w-[260px]">
                        {c.lastContact ? (
                          <>
                            <span className="text-[13px]">
                              {c.lastContact.method}, {formatDate(c.lastContact.at.slice(0, 10))}
                            </span>
                            <span className="line-clamp-1 block text-xs text-muted-foreground">
                              {c.lastContact.note}
                            </span>
                          </>
                        ) : (
                          <Pill tone="bad">Never chased</Pill>
                        )}
                      </TD>
                      <TD>
                        {c.state === "none" ? (
                          <span className="text-xs text-muted-foreground">Not set</span>
                        ) : (
                          <span className="flex items-center gap-2">
                            {formatDate(c.nextFollowUp ?? "")}
                            {c.state === "overdue" ? <Pill tone="bad">Late</Pill> : null}
                            {c.state === "today" ? <Pill tone="warn">Today</Pill> : null}
                          </span>
                        )}
                      </TD>
                      <TD>
                        {c.promisedDate ? (
                          <span className="flex items-center gap-1.5">
                            <Clock className="size-3.5 text-muted-foreground" aria-hidden="true" />
                            {formatDate(c.promisedDate)}
                            {c.promiseMissed ? <Pill tone="bad">Missed</Pill> : null}
                          </span>
                        ) : (
                          <span className="text-xs text-muted-foreground">None</span>
                        )}
                      </TD>
                      <TD align="right">
                        <div
                          className="flex justify-end gap-2"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <Link
                            to="/statements"
                            search={{ client: c.clientId }}
                            aria-label={`Open statement for ${c.client}`}
                            title="Open statement"
                            className="lf-iconact"
                            data-tone="neutral"
                          >
                            <FileText aria-hidden="true" />
                          </Link>
                          {canLog ? (
                            <Button size="sm" onClick={() => setLogging(c)}>
                              Log follow-up
                            </Button>
                          ) : null}
                        </div>
                      </TD>
                    </TR>
                  ))}
                </TBody>
              </Table>
            </TableWrap>
            {pages > 1 ? (
              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-[13px] text-muted-foreground">
                <span>
                  Page {page} of {pages}
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                  >
                    <ChevronLeft className="size-4" /> Previous
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={page >= pages}
                    onClick={() => setPage((p) => Math.min(pages, p + 1))}
                  >
                    Next <ChevronRight className="size-4" />
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </Panel>

      <ApprovalInvoiceDetailDialog
        invoice={detail}
        canLog={canLog}
        onClose={() => setDetail(null)}
        onLog={(c) => setLogging(c)}
      />
      <LogApprovalFollowUpDialog
        invoice={logging}
        busy={busy}
        onClose={() => setLogging(null)}
        onSave={(id, input) => {
          const c = logging;
          if (c && c.id === id) void save(c, input);
        }}
      />
    </div>
  );
}
