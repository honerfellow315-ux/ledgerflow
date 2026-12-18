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
import { getInvoiceApprovalFollowUp } from "@/lib/actions/approvalFollowUps";
import { formatDate, formatMoney } from "@/lib/ledger/calc";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { METHODS, dayIso } from "@/lib/followUps/data";
import { waitTone, type ApprovalRow } from "@/lib/approvalFollowUps/data";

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

const STATUS_LABEL = { paid: "Paid", partial: "Partly paid", unpaid: "Unpaid" } as const;

/* ------------------------------------------------------------- log */

function ApprovalLogForm({
  invoice,
  busy,
  onCancel,
  onSave,
}: {
  invoice: ApprovalRow;
  busy: boolean;
  onCancel: () => void;
  onSave: (input: ApprovalFollowUpInput) => void;
}) {
  const [method, setMethod] = useState(METHODS[0]!);
  const [note, setNote] = useState("");
  const [promised, setPromised] = useState(invoice.promisedDate ?? "");
  const [next, setNext] = useState(dayIso(3));
  return (
    <>
      <DialogHeader>
        <DialogTitle>Log an approval follow-up</DialogTitle>
        <DialogDescription>
          {invoice.client}, invoice {invoice.number} ({formatMoney(invoice.total)},{" "}
          {invoice.approved ? "approved" : "waiting for approval"}). Write what happened in your own
          words.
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
            placeholder="For example: Spoke to the manager, they will approve this invoice on Friday"
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="afu-promised">Promised date (empty = no date given)</Label>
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
  invoice,
  busy,
  onClose,
  onSave,
}: {
  invoice: ApprovalRow | null;
  busy: boolean;
  onClose: () => void;
  onSave: (id: string, input: ApprovalFollowUpInput) => void;
}) {
  return (
    <Dialog open={invoice !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        {invoice ? (
          <ApprovalLogForm
            key={invoice.id}
            invoice={invoice}
            busy={busy}
            onCancel={onClose}
            onSave={(i) => onSave(invoice.id, i)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------- details */

export function ApprovalInvoiceDetailDialog({
  invoice,
  onClose,
  onLog,
  canLog,
}: {
  invoice: ApprovalRow | null;
  onClose: () => void;
  onLog: (i: ApprovalRow) => void;
  canLog: boolean;
}) {
  const detailQ = useQuery({
    queryKey: ["approvalFollowUps", "detail", invoice?.id, invoice?.contactCount, invoice?.total],
    queryFn: () => unwrap(getInvoiceApprovalFollowUp({ data: { invoiceId: invoice?.id ?? "" } })),
    enabled: invoice !== null,
  });
  const d = detailQ.data;
  return (
    <Dialog open={invoice !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-2xl overflow-y-auto">
        {invoice ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {invoice.client}, invoice {invoice.number}
              </DialogTitle>
              <DialogDescription>
                {formatMoney(invoice.total)} dated {formatDate(invoice.invoiceDate)}.{" "}
                {STATUS_LABEL[invoice.status]}.
              </DialogDescription>
            </DialogHeader>

            <div className="flex flex-wrap items-center gap-2">
              {invoice.approved ? (
                <Pill tone="good">Approved</Pill>
              ) : (
                <>
                  <Pill tone="warn">Unapproved</Pill>
                  <Pill tone={waitTone(invoice.daysWaiting)}>
                    Waiting {invoice.daysWaiting} days
                  </Pill>
                </>
              )}
              <span className="text-[13px] text-muted-foreground">
                Outstanding {formatMoney(invoice.outstanding)}
              </span>
            </div>

            {detailQ.isLoading ? <p className="text-sm text-muted-foreground">Loading…</p> : null}
            {detailQ.isError ? (
              <p className="text-sm text-destructive">
                {errorMessage(detailQ.error, "The details could not be loaded.")}
              </p>
            ) : null}

            {d ? (
              <div>
                <div className="mb-2 flex items-center justify-between gap-2">
                  <h3 className="text-[12px] font-semibold uppercase tracking-wide text-muted-foreground">
                    Contact history
                  </h3>
                  <div className="flex items-center gap-2">
                    <Button size="sm" variant="outline" asChild>
                      <Link to="/statements" search={{ client: invoice.clientId }}>
                        Open statement
                      </Link>
                    </Button>
                    {canLog ? (
                      <Button size="sm" onClick={() => onLog(invoice)}>
                        Log follow-up
                      </Button>
                    ) : null}
                  </div>
                </div>
                {d.contacts.length === 0 ? (
                  <p className="rounded-md border border-border bg-surface-muted/50 px-3 py-2.5 text-[13px] text-muted-foreground">
                    Nobody has chased this invoice yet.
                  </p>
                ) : (
                  <ol className="space-y-2.5 border-l border-border pl-4">
                    {d.contacts.map((c) => (
                      <li key={c.id} className="text-[13px]">
                        <span className="font-medium text-foreground">{c.method}</span>{" "}
                        <span className="text-muted-foreground">by {c.by || "someone"}</span>
                        {c.earlier ? (
                          <span className="ml-1 text-xs text-muted-foreground">
                            (earlier chase, whole client)
                          </span>
                        ) : null}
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
            ) : null}
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
