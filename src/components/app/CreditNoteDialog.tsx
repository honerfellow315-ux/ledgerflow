import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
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
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Field } from "./Field";
import { useLedger } from "@/lib/ledger/store";
import { usePermissions } from "@/lib/ledger/permissions";
import { errorMessage } from "@/lib/payroll/queries";
import {
  creditNoteTotal,
  creditNoteVat,
  formatHours,
  formatMoney,
  round2,
} from "@/lib/ledger/calc";
import type { CreditNote, CreditNoteLineItem, CreditNoteStatus } from "@/lib/ledger/types";

const NO_INVOICE = "none";

type BillingType = "amount" | "hours" | "items";

interface LineItemForm {
  key: string;
  description: string;
  quantity: string;
  unitPrice: string;
  /** Quantity is a number of hours. */
  isHours: boolean;
}

const blankLineItem = (): LineItemForm => ({
  key: Math.random().toString(36).slice(2),
  description: "",
  quantity: "1",
  unitPrice: "",
  isHours: false,
});

const blank = {
  number: "",
  clientId: "",
  invoiceId: NO_INVOICE,
  date: "",
  reason: "",
  description: "",
  description2: "",
  billingType: "amount" as BillingType,
  amountExVat: "",
  hours: "",
  rate: "",
  vatIncluded: true,
  vatRate: "20",
  status: "draft" as CreditNoteStatus,
  approved: false,
  comments: "",
  lineItems: [] as LineItemForm[],
};

const today = () => new Date().toISOString().slice(0, 10);

/** Validation messages. Fields are explicitly optional so clearing one by
 * assigning `undefined` is type-safe under exactOptionalPropertyTypes. */
type Errors = { [K in keyof typeof blank]?: string | undefined };

export function CreditNoteDialog({
  open,
  onOpenChange,
  note,
  defaultClientId,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  note?: CreditNote | null | undefined;
  defaultClientId?: string | undefined;
}) {
  const { data, addCreditNote, updateCreditNote } = useLedger();
  const { can } = usePermissions();
  const canApprove = can("creditNotes", "approve");
  const [form, setForm] = useState(blank);
  const [errors, setErrors] = useState<Errors>({});
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setSubmitting(false);
    if (note) {
      setForm({
        number: note.number,
        clientId: note.clientId,
        invoiceId: note.invoiceId ?? NO_INVOICE,
        date: note.date,
        reason: note.reason,
        description: note.description ?? "",
        description2: note.description2 ?? "",
        billingType:
          note.lineItems && note.lineItems.length > 0
            ? "items"
            : note.hours != null && note.rate != null
              ? "hours"
              : "amount",
        amountExVat: String(note.amountExVat),
        hours: note.hours != null ? String(note.hours) : "",
        rate: note.rate != null ? String(note.rate) : "",
        vatIncluded: note.vatIncluded,
        vatRate: String(note.vatRate),
        status: note.status,
        approved: note.approved ?? false,
        comments: note.comments ?? "",
        lineItems: (note.lineItems ?? []).map((li) => ({
          key: li.id,
          description: li.description,
          quantity: String(li.quantity),
          unitPrice: String(li.unitPrice),
          isHours: li.isHours ?? false,
        })),
      });
      return;
    }
    const year = today().slice(0, 4);
    const seq = String(data.creditNotes.length + 1).padStart(4, "0");
    setForm({
      ...blank,
      number: `${data.settings.creditNotePrefix}${year}-${seq}`,
      clientId: defaultClientId ?? data.clients[0]?.id ?? "",
      date: today(),
      vatRate: String(data.settings.defaultVatRate),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, note, defaultClientId]);

  const set = <K extends keyof typeof blank>(key: K, value: (typeof blank)[K]) => {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const clientInvoices = useMemo(
    () => data.invoices.filter((i) => i.clientId === form.clientId),
    [data.invoices, form.clientId],
  );

  const linkedPo = useMemo(
    () => (data.invoices.find((i) => i.id === form.invoiceId)?.poReference ?? "").trim(),
    [data.invoices, form.invoiceId],
  );

  // Amount ex VAT worked out from the billing type; null for a typed Fixed Amount.
  const computedAmount = useMemo(() => {
    if (form.billingType === "hours") {
      return round2((Number(form.hours) || 0) * (Number(form.rate) || 0));
    }
    if (form.billingType === "items") {
      return round2(
        form.lineItems.reduce(
          (acc, li) => acc + (Number(li.quantity) || 0) * (Number(li.unitPrice) || 0),
          0,
        ),
      );
    }
    return null;
  }, [form.billingType, form.hours, form.rate, form.lineItems]);

  const lineHours = useMemo(
    () =>
      round2(
        form.lineItems.reduce((acc, li) => acc + (li.isHours ? Number(li.quantity) || 0 : 0), 0),
      ),
    [form.lineItems],
  );

  const preview = useMemo(() => {
    const draft = {
      amountExVat: computedAmount ?? (Number(form.amountExVat) || 0),
      vatIncluded: form.vatIncluded,
      vatRate: Number(form.vatRate) || 0,
    } as CreditNote;
    return {
      ex: draft.amountExVat,
      vat: creditNoteVat(draft),
      total: creditNoteTotal(draft),
    };
  }, [computedAmount, form.amountExVat, form.vatIncluded, form.vatRate]);

  const setLineItem = (key: string, patch: Partial<LineItemForm>) =>
    setForm((f) => ({
      ...f,
      lineItems: f.lineItems.map((li) => (li.key === key ? { ...li, ...patch } : li)),
    }));
  const addLineItem = () =>
    setForm((f) => ({ ...f, lineItems: [...f.lineItems, blankLineItem()] }));
  const removeLineItem = (key: string) =>
    setForm((f) => ({ ...f, lineItems: f.lineItems.filter((li) => li.key !== key) }));

  const validate = (): Errors => {
    const next: Errors = {};
    if (!form.number.trim()) next.number = "Credit note number is required.";
    else if (
      data.creditNotes.some(
        (n) => n.number.toLowerCase() === form.number.trim().toLowerCase() && n.id !== note?.id,
      )
    ) {
      next.number = "That credit note number already exists.";
    }
    if (!form.clientId) next.clientId = "Select a client.";
    if (!form.date) next.date = "Enter a credit note date.";
    if (!form.reason.trim()) next.reason = "Reason is required.";

    if (form.billingType === "hours") {
      const hours = Number(form.hours);
      const rate = Number(form.rate);
      if (form.hours.trim() === "" || !Number.isFinite(hours) || hours <= 0)
        next.hours = "Enter hours greater than zero.";
      if (form.rate.trim() === "" || !Number.isFinite(rate) || rate <= 0)
        next.rate = "Enter a rate greater than zero.";
    } else if (form.billingType === "items") {
      if (form.lineItems.length === 0) next.lineItems = "Add at least one line item.";
      else if (form.lineItems.some((li) => !li.description.trim()))
        next.lineItems = "Every line item needs a description.";
      else if ((computedAmount ?? 0) <= 0)
        next.lineItems = "Enter a quantity and unit price for at least one line item.";
    } else {
      const amount = Number(form.amountExVat);
      if (form.amountExVat.trim() === "") next.amountExVat = "Amount is required.";
      else if (!Number.isFinite(amount)) next.amountExVat = "Amount must be a number.";
      else if (amount < 0) next.amountExVat = "Amount cannot be negative.";
      else if (amount <= 0) next.amountExVat = "Amount must be greater than zero.";
    }

    if (form.vatIncluded) {
      const rate = Number(form.vatRate);
      if (form.vatRate.trim() === "") next.vatRate = "VAT rate is required.";
      else if (!Number.isFinite(rate)) next.vatRate = "VAT rate must be a number.";
      else if (rate < 0 || rate > 100) next.vatRate = "VAT rate must be between 0 and 100.";
    }
    return next;
  };

  const submit = async (): Promise<void> => {
    if (submitting) return;
    const next = validate();
    setErrors(next);
    if (Object.keys(next).length > 0) {
      toast.error(next.lineItems ?? "Check the highlighted fields.");
      return;
    }

    const lineItemsPayload: CreditNoteLineItem[] | undefined =
      form.billingType === "items"
        ? form.lineItems.map((li, i) => {
            const quantity = Number(li.quantity) || 0;
            const unitPrice = Number(li.unitPrice) || 0;
            return {
              id: li.key,
              creditNoteId: note?.id ?? "",
              description: li.description.trim(),
              quantity,
              unitPrice,
              amountExVat: round2(quantity * unitPrice),
              orderIndex: i,
              isHours: li.isHours,
            };
          })
        : undefined;

    const payload = {
      number: form.number.trim(),
      clientId: form.clientId,
      invoiceId: form.invoiceId === NO_INVOICE ? "" : form.invoiceId,
      date: form.date,
      reason: form.reason.trim(),
      description: form.description.trim(),
      description2: form.description2.trim(),
      amountExVat: computedAmount ?? Number(form.amountExVat),
      // 0 (not undefined) so switching away from Hours x Rate really clears them server-side.
      hours: form.billingType === "hours" ? Number(form.hours) : 0,
      rate: form.billingType === "hours" ? Number(form.rate) : 0,
      vatIncluded: form.vatIncluded,
      vatRate: form.vatIncluded ? Number(form.vatRate) || 0 : 0,
      status: form.status,
      approved: form.approved,
      comments: form.comments.trim(),
      // On edit, an empty list (not undefined) tells the server to delete the old line items
      // when the credit note was switched to Hours or Fixed Amount.
      lineItems: lineItemsPayload ?? (note ? [] : undefined),
    };

    setSubmitting(true);
    try {
      // Wait for the server: only say "saved" when it really was saved.
      if (note) {
        await updateCreditNote(note.id, payload);
        toast.success("Credit note updated.");
      } else {
        await addCreditNote(payload);
        toast.success("Credit note created.");
      }
      onOpenChange(false);
    } catch (err) {
      // Keep the dialog open so nothing typed is lost, and show the real reason.
      toast.error(errorMessage(err, "The credit note could not be saved. Please try again."));
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="text-base">
            {note ? "Edit Credit Note" : "Create Credit Note"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            Credit raised against a client, optionally linked to one of their invoices.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Credit Note Number" htmlFor="cn-number" error={errors.number}>
            <Input
              id="cn-number"
              value={form.number}
              onChange={(e) => set("number", e.target.value)}
            />
          </Field>
          <Field label="Client" error={errors.clientId}>
            <Select
              value={form.clientId}
              onValueChange={(v) => {
                setForm((f) => ({ ...f, clientId: v, invoiceId: NO_INVOICE }));
                setErrors((e) => ({ ...e, clientId: undefined }));
              }}
            >
              <SelectTrigger>
                <SelectValue placeholder="Select client" />
              </SelectTrigger>
              <SelectContent>
                {data.clients.length === 0 ? (
                  <SelectItem value="none" disabled>
                    No clients yet
                  </SelectItem>
                ) : (
                  data.clients.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.company}
                    </SelectItem>
                  ))
                )}
              </SelectContent>
            </Select>
          </Field>
          <Field
            label="Linked Invoice"
            hint={
              form.invoiceId === NO_INVOICE
                ? "Optional — leave unlinked for a general credit."
                : `PO No. (from invoice): ${linkedPo || "— none on that invoice"}`
            }
          >
            <Select value={form.invoiceId} onValueChange={(v) => set("invoiceId", v)}>
              <SelectTrigger>
                <SelectValue placeholder="No linked invoice" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_INVOICE}>No linked invoice</SelectItem>
                {clientInvoices.map((i) => (
                  <SelectItem key={i.id} value={i.id}>
                    {i.number}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Date" htmlFor="cn-date" error={errors.date}>
            <Input
              id="cn-date"
              type="date"
              value={form.date}
              onChange={(e) => set("date", e.target.value)}
            />
          </Field>
          <Field label="Reason" htmlFor="cn-reason" className="sm:col-span-2" error={errors.reason}>
            <Input
              id="cn-reason"
              value={form.reason}
              onChange={(e) => set("reason", e.target.value)}
              placeholder="Overcharge correction"
            />
          </Field>
          <Field label="Description" htmlFor="cn-description" className="sm:col-span-2">
            <Textarea
              id="cn-description"
              rows={2}
              value={form.description}
              onChange={(e) => set("description", e.target.value)}
              placeholder="Optional — more detail about this credit"
            />
          </Field>
          <Field
            label="Second Description (optional)"
            htmlFor="cn-description2"
            hint="Shown under the main description. Works with Fixed Amount, Hours × Rate and Line Items."
            className="sm:col-span-2"
          >
            <Textarea
              id="cn-description2"
              rows={2}
              value={form.description2}
              onChange={(e) => set("description2", e.target.value)}
              placeholder="Extra detail, e.g. site, period or job reference"
            />
          </Field>
          <Field label="Billing Type" className="sm:col-span-2">
            <Select
              value={form.billingType}
              onValueChange={(v) => {
                setForm((f) => ({
                  ...f,
                  billingType: v as BillingType,
                  // A first empty row so Line Items is ready to type into.
                  lineItems:
                    v === "items" && f.lineItems.length === 0 ? [blankLineItem()] : f.lineItems,
                }));
                setErrors((e) => ({
                  ...e,
                  amountExVat: undefined,
                  hours: undefined,
                  rate: undefined,
                  lineItems: undefined,
                }));
              }}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="amount">Fixed Amount</SelectItem>
                <SelectItem value="hours">Hours × Rate</SelectItem>
                <SelectItem value="items">Line Items</SelectItem>
              </SelectContent>
            </Select>
          </Field>

          {form.billingType === "items" ? (
            <div className="space-y-2 sm:col-span-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Line Items
              </p>
              <div className="space-y-2">
                {form.lineItems.map((li) => (
                  <div key={li.key} className="flex items-start gap-2">
                    <Input
                      className="flex-[3]"
                      placeholder="Description"
                      value={li.description}
                      onChange={(e) => {
                        setLineItem(li.key, { description: e.target.value });
                        setErrors((er) => ({ ...er, lineItems: undefined }));
                      }}
                    />
                    <Input
                      className="flex-1"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Qty"
                      value={li.quantity}
                      onChange={(e) => setLineItem(li.key, { quantity: e.target.value })}
                    />
                    <Input
                      className="flex-1"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="Unit price"
                      value={li.unitPrice}
                      onChange={(e) => setLineItem(li.key, { unitPrice: e.target.value })}
                    />
                    <label
                      className="flex h-9 shrink-0 cursor-pointer items-center gap-1.5 text-[12px] text-muted-foreground"
                      title="Tick if this line's Qty is a number of hours."
                    >
                      <Checkbox
                        checked={li.isHours}
                        onCheckedChange={(v) => setLineItem(li.key, { isHours: v === true })}
                        aria-label="Quantity is hours"
                      />
                      Hrs
                    </label>
                    <div className="flex h-9 w-24 items-center justify-end text-[13px] num">
                      {formatMoney((Number(li.quantity) || 0) * (Number(li.unitPrice) || 0))}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => removeLineItem(li.key)}
                      aria-label="Remove line item"
                    >
                      ×
                    </Button>
                  </div>
                ))}
              </div>
              {errors.lineItems ? (
                <p className="text-[12px] text-destructive">{errors.lineItems}</p>
              ) : null}
              <Button variant="outline" size="sm" onClick={addLineItem}>
                + Add Line Item
              </Button>
              {lineHours > 0 ? (
                <p className="text-[12px] text-muted-foreground">
                  Total hours on ticked lines: {formatHours(lineHours)}
                </p>
              ) : null}
              <Field
                label="Amount ex VAT (£)"
                hint="Calculated automatically as the sum of line items."
              >
                <Input readOnly disabled value={formatMoney(computedAmount ?? 0)} />
              </Field>
            </div>
          ) : form.billingType === "hours" ? (
            <>
              <Field label="Hours" htmlFor="cn-hours" error={errors.hours}>
                <Input
                  id="cn-hours"
                  type="number"
                  min="0"
                  step="0.25"
                  value={form.hours}
                  onChange={(e) => set("hours", e.target.value)}
                />
              </Field>
              <Field label="Rate (£/hr)" htmlFor="cn-rate" error={errors.rate}>
                <Input
                  id="cn-rate"
                  type="number"
                  min="0"
                  step="0.01"
                  value={form.rate}
                  onChange={(e) => set("rate", e.target.value)}
                />
              </Field>
              <Field
                label="Amount ex VAT (£)"
                hint="Calculated automatically from Hours × Rate."
                className="sm:col-span-2"
              >
                <Input readOnly disabled value={formatMoney(computedAmount ?? 0)} />
              </Field>
            </>
          ) : (
            <Field label="Amount ex VAT (£)" htmlFor="cn-amount" error={errors.amountExVat}>
              <Input
                id="cn-amount"
                type="number"
                min="0"
                step="0.01"
                value={form.amountExVat}
                onChange={(e) => set("amountExVat", e.target.value)}
              />
            </Field>
          )}
          <Field label="VAT Rate (%)" htmlFor="cn-vat-rate" error={errors.vatRate}>
            <Input
              id="cn-vat-rate"
              type="number"
              min="0"
              max="100"
              step="0.5"
              disabled={!form.vatIncluded}
              value={form.vatRate}
              onChange={(e) => set("vatRate", e.target.value)}
            />
          </Field>
          <Field label="VAT Included" hint="Turn off for zero-rated or VAT-exempt credits.">
            <div className="flex h-9 items-center gap-2">
              <Switch
                id="cn-vat"
                checked={form.vatIncluded}
                onCheckedChange={(v) => set("vatIncluded", v)}
              />
              <span className="text-[13px] text-muted-foreground">
                {form.vatIncluded ? "VAT applied" : "No VAT"}
              </span>
            </div>
          </Field>
          <Field label="Status">
            <Select value={form.status} onValueChange={(v) => set("status", v as CreditNoteStatus)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="draft">Draft</SelectItem>
                <SelectItem value="issued">Issued</SelectItem>
                <SelectItem value="applied">Applied</SelectItem>
              </SelectContent>
            </Select>
          </Field>
          <Field
            label="Approval Status"
            hint={
              canApprove
                ? "Separate from the credit note status — used for internal sign-off."
                : "Only users with the Approve permission can change this."
            }
          >
            <div className="flex h-9 items-center gap-2">
              <Switch
                checked={form.approved}
                onCheckedChange={(v) => set("approved", v)}
                disabled={!canApprove}
                id="cn-approved"
              />
              <span className="text-[13px] text-muted-foreground">
                {form.approved ? "Approved" : "Unapproved"}
              </span>
            </div>
          </Field>
          <Field label="Comments" htmlFor="cn-comments" className="sm:col-span-2">
            <Textarea
              id="cn-comments"
              rows={2}
              value={form.comments}
              onChange={(e) => set("comments", e.target.value)}
            />
          </Field>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-sm border border-border bg-surface-muted px-4 py-3">
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Amount ex VAT
            </p>
            <p className="num text-[15px] font-semibold">{formatMoney(preview.ex)}</p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              VAT
            </p>
            <p className="num text-[15px] font-semibold">{formatMoney(preview.vat)}</p>
          </div>
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
              Credit total
            </p>
            <p className="num text-[15px] font-semibold">{formatMoney(preview.total)}</p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button size="sm" onClick={submit} disabled={submitting}>
            {submitting ? "Saving…" : note ? "Save Changes" : "Create Credit Note"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
