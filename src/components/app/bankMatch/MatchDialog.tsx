import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatDate, formatMoney, round2 } from "@/lib/ledger/calc";
import {
  amountFits,
  textHasClientName,
  type BankLine,
  type InvoiceRef,
} from "@/lib/bankMatch/data";

export function MatchDialog({
  line,
  invoices,
  busy,
  onClose,
  onChoose,
}: {
  line: BankLine | null;
  invoices: InvoiceRef[];
  busy: boolean;
  onClose: () => void;
  onChoose: (invoiceIds: string[]) => void;
}) {
  const [q, setQ] = useState("");
  // The parent gives this dialog a new key per line, so this starts from that line's choice.
  const [picked, setPicked] = useState<string[]>(() =>
    line?.invoiceIds?.length ? line.invoiceIds : line?.invoiceId ? [line.invoiceId] : [],
  );
  const needle = q.trim().toLowerCase();
  const chosen = picked.flatMap((id) => invoices.find((i) => i.id === id) ?? []);
  const total = round2(chosen.reduce((t, i) => t + i.total, 0));
  const gap = line ? round2(line.amount - total) : 0;
  const rank = (i: InvoiceRef) =>
    line
      ? Number(amountFits(line.amount, i)) * 2 +
        Number(textHasClientName(line.description, i.client))
      : 0;
  const list = line
    ? invoices
        .filter((i) => `${i.number} ${i.client}`.toLowerCase().includes(needle))
        .sort(
          (a, b) => rank(b) - rank(a) || b.number.localeCompare(a.number, "en", { numeric: true }),
        )
        .slice(0, 100)
    : [];
  const toggle = (id: string) =>
    setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));

  return (
    <Dialog open={line !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        {line ? (
          <>
            <DialogHeader>
              <DialogTitle>Choose the invoice(s)</DialogTitle>
              <DialogDescription>
                {formatDate(line.date)}, {formatMoney(line.amount)}, {line.description}. Tick every
                invoice this payment covers. This only marks the match; no payment or invoice is
                changed.
              </DialogDescription>
            </DialogHeader>
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Search invoice number or client"
              aria-label="Search invoices"
            />
            {list.length === 0 ? (
              <p className="text-sm text-muted-foreground">No invoice found.</p>
            ) : null}
            <ul className="max-h-[45vh] space-y-2 overflow-y-auto">
              {list.map((i) => (
                <li key={i.id}>
                  <label className="flex w-full cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2.5 text-[13px] text-foreground hover:bg-accent/40">
                    <input
                      type="checkbox"
                      checked={picked.includes(i.id)}
                      onChange={() => toggle(i.id)}
                    />
                    <span className="flex-1">
                      <span className="font-medium">
                        {i.number}, {i.client}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {i.outstanding > 0.004 ? `${formatMoney(i.outstanding)} owed` : "Paid"}
                        {amountFits(line.amount, i) ? ", amount agrees" : ""}
                      </span>
                    </span>
                    <span className="num font-medium">{formatMoney(i.total)}</span>
                  </label>
                </li>
              ))}
            </ul>
            <p className="text-sm" aria-live="polite">
              Selected {chosen.length}: <b className="num">{formatMoney(total)}</b> of{" "}
              <b className="num">{formatMoney(line.amount)}</b>
              {chosen.length === 0
                ? ""
                : Math.abs(gap) < 0.005
                  ? " (amounts agree)"
                  : gap > 0
                    ? ` (${formatMoney(gap)} of the payment is left over)`
                    : ` (part payment, ${formatMoney(-gap)} less than the invoices)`}
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button disabled={busy || chosen.length === 0} onClick={() => onChoose(picked)}>
                Match {chosen.length || ""} invoice{chosen.length === 1 ? "" : "s"}
              </Button>
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
