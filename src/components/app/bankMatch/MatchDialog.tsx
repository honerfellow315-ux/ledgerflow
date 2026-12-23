import { useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { formatDate, formatMoney } from "@/lib/ledger/calc";
import { amountFits, type BankLine, type InvoiceRef } from "@/lib/bankMatch/data";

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
  onChoose: (invoiceId: string) => void;
}) {
  const [q, setQ] = useState("");
  const needle = q.trim().toLowerCase();
  const list = line
    ? invoices
        .filter((i) => `${i.number} ${i.client}`.toLowerCase().includes(needle))
        .sort(
          (a, b) =>
            Number(amountFits(line.amount, b)) - Number(amountFits(line.amount, a)) ||
            Math.abs(line.amount - a.total) - Math.abs(line.amount - b.total),
        )
        .slice(0, 50)
    : [];
  return (
    <Dialog open={line !== null} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        {line ? (
          <>
            <DialogHeader>
              <DialogTitle>Choose the invoice</DialogTitle>
              <DialogDescription>
                {formatDate(line.date)}, {formatMoney(line.amount)}, {line.description}. This only
                marks the match; no payment or invoice is changed.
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
            <ul className="space-y-2">
              {list.map((i) => (
                <li key={i.id}>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => onChoose(i.id)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-border px-3 py-2.5 text-left text-[13px] text-foreground hover:bg-accent/40"
                  >
                    <span>
                      <span className="font-medium">
                        {i.number}, {i.client}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {i.outstanding > 0.004 ? `${formatMoney(i.outstanding)} owed` : "Paid"}
                        {amountFits(line.amount, i) ? ", amount agrees" : ""}
                      </span>
                    </span>
                    <span className="num font-medium">{formatMoney(i.total)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
