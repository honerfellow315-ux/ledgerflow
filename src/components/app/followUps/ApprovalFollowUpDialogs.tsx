import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Pill } from "@/components/app/timesheets/badges";
import { getClientApprovalFollowUp } from "@/lib/actions/approvalFollowUps";
import { formatDate, formatMoney } from "@/lib/ledger/calc";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { METHODS, dayIso } from "@/lib/followUps/data";
import { waitTone, type ApprovalClient, type ClientInvoice } from "@/lib/approvalFollowUps/data";
import { formatMonthLabel } from "@/lib/payroll/calc";

export interface ApprovalFollowUpInput {
  method: string;
  note: string;
  promisedDate: string | null;
  nextFollowUp: string | null;
}

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-GB", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });

/* ------------------------------------------------------------- log */

function ApprovalLogForm({
  client,
  busy,
  onCancel,
  onSave,
}: {
  client: ApprovalClient;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: ApprovalFollowUpInput) => void;
}) {
  const [method, setMethod] = useState(METHODS[0]!);
  const [note, setNote] = useState("");
  const [promised, setPromised] = useState(client.promisedDate ?? "");
  const [next, setNext] = useState(dayIso(3));
  return (
    <>
      <DialogHeader>
        <DialogTitle>Log an approval follow-up</DialogTitle>
        <DialogDescription>
          {client.client}, {formatMoney(client.amount)} waiting for approval. Write what happened in
          your own words.
        </DialogDescription>
      </DialogHeader>
      <div className="space-y-3">
        <div className="space-y-1.5">
          <Label>How did you chase?</Label>
          <Select value={method} onValueChange={setMethod}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {METHODS.map((m) => (
                <SelectItem key={m} value={m}>
                  {m}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="afu-note">What happened?</Label>
          <Textarea
            id="afu-note"
            rows={3}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="For example: Spoke to the manager, they will approve the invoices on Friday"
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="afu-promised">Will approve on (empty = no date given)</Label>
            <Input
              id="afu-promised"
              type="date"
              value={promised}
              onChange={(e) => setPromised(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="afu-next">Follow up again on</Label>
            <Input
              id="afu-next"
              type="date"
              value={next}
              onChange={(e) => setNext(e.target.value)}
            />
          </div>
        </div>
      </div>
      <DialogFooter>
        <Button variant="outline" onClick={onCancel}>
          Cancel
        </Button>
        <Button
          disabled={busy || note.trim().length === 0}
          onClick={() =>
            onSave({
              method,
              note: note.trim(),
              promisedDate: promised || null,
              nextFollowUp: next || null,
            })
          }
        >
          {busy ? "Saving…" : "Save follow-up"}
        </Button>
      </DialogFooter>
    </>
  );
}

export function LogApprovalFollowUpDialog({
  client,
  busy,
  onClose,
  onSave,
}: {
  client: ApprovalClient | null;
  busy: boolean;
  onClose: () => void;
  onSave: (id: string, input: ApprovalFollowUpInput) => void;
}) {
  return (
    <Dialog open={client !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        {client ? (
          <ApprovalLogForm
            key={client.id}
            client={client}
            busy={busy}
            onCancel={onClose}
            onSave={(i) => onSave(client.id, i)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------- month-wise invoices */

const STATUS_LABEL = { paid: "Paid", partial: "Partly paid", unpaid: "Unpaid" } as const;

/**
 * Every invoice of the client grouped by invoice month (newest month first). Inside a month the
 * approved invoices come first, then the unapproved ones (those are the ones to chase).
 */
function MonthlyInvoices({ invoices }: { invoices: ClientInvoice[] }) {
  const months = new Map<string, ClientInvoice[]>();
  for (const i of invoices) {
    const key = i.invoiceDate.slice(0, 7);
    months.set(key, [...(months.get(key) ?? []), i]);
  }
  const keys = [...months.keys()].sort((a, b) => b.localeCompare(a));
  if (keys.length === 0) {
    return <p className="text-sm text-muted-foreground">This client has no invoices.</p>;
  }
  return (
    <div className="space-y-4">
      {keys.map((key) => {
        const list = [...(months.get(key) ?? [])].sort(
          (a, b) => Number(b.approved) - Number(a.approved) || a.number.localeCompare(b.number),
        );
        const approved = list.filter((i) => i.approved).length;
        const unapproved = list.length - approved;
        return (
          <section key={key}>
            <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-[13px] font-semibold text-foreground">{formatMonthLabel(key)}</h3>
              <span className="text-xs text-muted-foreground">
                {approved} approved · {unapproved} unapproved
              </span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="w-full min-w-[620px] text-[13px]">
                <thead>
                  <tr className="border-b border-border bg-surface-muted/50 text-left text-muted-foreground">
                    <th className="px-3 py-2 font-medium">Invoice</th>
                    <th className="px-3 py-2 font-medium">Invoice date</th>
                    <th className="px-3 py-2 font-medium">Approval</th>
                    <th className="px-3 py-2 font-medium">Waiting</th>
                    <th className="px-3 py-2 text-right font-medium">Total</th>
                    <th className="px-3 py-2 text-right font-medium">Outstanding</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((i) => (
                    <tr key={i.id} className="border-b border-border last:border-0">
                      <td className="px-3 py-2 font-medium">
                        {i.number}
                        <span className="ml-2 text-xs font-normal text-muted-foreground">
                          {STATUS_LABEL[i.status]}
                        </span>
                      </td>
                      <td className="px-3 py-2">{formatDate(i.invoiceDate)}</td>
                      <td className="px-3 py-2">
                        {i.approved ? (
                          <Pill tone="good">Approved</Pill>
                        ) : (
                          <Pill tone="warn">Unapproved</Pill>
                        )}
                      </td>
                      <td className="px-3 py-2">
                        {i.approved ? (
                          <span className="text-xs text-muted-foreground">—</span>
                        ) : (
                          <Pill tone={waitTone(i.daysWaiting)}>{i.daysWaiting} days</Pill>
                        )}
                      </td>
                      <td className="num px-3 py-2 text-right">{formatMoney(i.total)}</td>
                      <td className="num px-3 py-2 text-right">{formatMoney(i.outstanding)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
    </div>
  );
}

/* ---------------------------------------------------------- details */

export function ApprovalClientDetailDialog({
  client,
  onClose,
  onLog,
  canLog,
}: {
  client: ApprovalClient | null;
  onClose: () => void;
  onLog: (c: ApprovalClient) => void;
  canLog: boolean;
}) {
  const detailQ = useQuery({
    queryKey: ["approvalFollowUps", "detail", client?.id, client?.contactCount, client?.amount],
    queryFn: () => unwrap(getClientApprovalFollowUp({ data: { clientId: client?.id ?? "" } })),
    enabled: client !== null,
  });
  const d = detailQ.data;
  return (
    <Dialog open={client !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        {client ? (
          <>
            <DialogHeader>
              <DialogTitle>{client.client}</DialogTitle>
              <DialogDescription>
                {formatMoney(client.amount)} waiting for approval across {client.invoiceCount}{" "}
                {client.invoiceCount === 1 ? "invoice" : "invoices"}.
              </DialogDescription>
            </DialogHeader>

            {detailQ.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
            {detailQ.isError ? (
              <p className="text-sm text-destructive">
                {errorMessage(detailQ.error, "The details could not be loaded.")}
              </p>
            ) : null}

            {d ? (
              <>
                <MonthlyInvoices invoices={d.allInvoices} />

                <div>
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <h3 className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                      Contact history
                    </h3>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="outline" asChild>
                        <Link to="/statements" search={{ client: client.id }}>
                          Open statement
                        </Link>
                      </Button>
                      {canLog ? (
                        <Button size="sm" onClick={() => onLog(client)}>
                          Log follow-up
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {d.contacts.length === 0 ? (
                    <p className="rounded-md border border-border bg-surface-muted/50 px-3 py-2.5 text-[13px] text-muted-foreground">
                      Nobody has chased this client about approval yet.
                    </p>
                  ) : (
                    <ol className="space-y-2.5 border-l border-border pl-4">
                      {d.contacts.map((c) => (
                        <li key={c.id} className="text-[13px]">
                          <span className="font-medium text-foreground">{c.method}</span>{" "}
                          <span className="text-muted-foreground">by {c.by || "someone"}</span>
                          <p className="mt-0.5 whitespace-pre-wrap text-foreground">{c.note}</p>
                          <div className="num text-xs text-muted-foreground">{when(c.at)}</div>
                        </li>
                      ))}
                    </ol>
                  )}
                  {d.contactCount > d.contacts.length ? (
                    <p className="mt-2 text-xs text-muted-foreground">
                      Showing the latest {d.contacts.length} of {d.contactCount}.
                    </p>
                  ) : null}
                </div>
              </>
            ) : null}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
