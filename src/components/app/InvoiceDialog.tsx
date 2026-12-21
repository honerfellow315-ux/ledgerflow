import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { errorMessage } from "@/lib/payroll/queries";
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
import {
  formatMoney,
  formatDate,
  formatHours,
  vatAmount,
  amountIncVat,
  paidForInvoice,
  invoiceHoursDisplay,
  hoursInvoiceAmount,
  round2,
  endClientOptions,
  suggestNextInvoiceNumber,
} from "@/lib/ledger/calc";
import type { Invoice, LedgerData, VatMode } from "@/lib/ledger/types";

/** Next number in line for this client's company (e.g. 644 -> 645), from the invoices that already exist. */
function nextInvoiceNumberFor(data: LedgerData, clientId: string): string {
  const c = data.clients.find((x) => x.id === clientId);
  const company = c?.companyId ? data.companies.find((co) => co.id === c.companyId) : undefined;
  const prefix = company?.invoicePrefix?.trim()
    ? company.invoicePrefix
    : data.settings.invoicePrefix;
  return suggestNextInvoiceNumber({
    invoices: data.invoices,
    clients: data.clients,
    clientId,
    prefix,
    fallbackNext: data.settings.nextInvoiceNumber,
  });
}

type BillingType = "amount" | "hours" | "items";

interface LineItemForm {
  key: string;
  description: string;
  quantity: string;
  unitPrice: string;
  /** Quantity is a number of hours (counts towards the invoice's total hours). */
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
  invoiceDate: "",
  dueDate: "",
  poReference: "",
  endClient: "",
  description: "",
  description2: "",
  billingType: "amount" as BillingType,
  amountExVat: "",
  hours: "",
  rate: "",
  payrollHours: "",
  payrollRate: "",
  vatIncluded: true,
  vatRate: "20",
  vatMode: "full" as VatMode,
  vatPaidBefore: "",
  paymentTerms: "30 days",
  notes: "",
  lineItems: [] as LineItemForm[],
  approved: false,
  originalInvoiceId: "" as string | undefined,
  // Not sent to the server as an invoice field — used client-side to link
  // the chosen Hours entry back to this invoice once it's created.
  hoursEntryId: "",
};

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (iso: string, days: number) => {
  const d = new Date(iso + "T00:00:00");
  d.setDate(d.getDate() + days);
  return d.toISOString().slice(0, 10);
};

export function InvoiceDialog({
  open,
  onOpenChange,
  invoice,
  defaultClientId,
  duplicateFrom,
  additionalFor,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  invoice?: Invoice | null | undefined;
  defaultClientId?: string | undefined;
  duplicateFrom?: Invoice | null | undefined;
  /** Create a new, independent "Additional Invoice" that references this original. */
  additionalFor?: Invoice | null | undefined;
}) {
  const { data, addInvoice, updateInvoice } = useLedger();
  const [form, setForm] = useState(blank);
  const [submitting, setSubmitting] = useState(false);
  // Client picker: nothing is listed until the person types in the search box.
  const [clientSearch, setClientSearch] = useState("");
  // Create → Review → Proceed workflow: the form is filled in "form" mode,
  // then a read-only summary is shown in "review" mode before the invoice is
  // actually created — this is also what prevents accidental duplicate
  // creation from repeated clicks (nothing is submitted until Confirm).
  const [step, setStep] = useState<"form" | "review">("form");

  useEffect(() => {
    if (open) {
      setSubmitting(false);
      setClientSearch("");
      setStep("form");
    }
  }, [open]);

  // The form is filled once when the dialog opens (or the target invoice changes). It reads the
  // latest ledger data through a ref so a background refetch can never reset what is being typed.
  const dataRef = useRef(data);
  dataRef.current = data;

  useEffect(() => {
    if (!open) return;
    const data = dataRef.current;
    if (invoice) {
      setForm({
        number: invoice.number,
        clientId: invoice.clientId,
        invoiceDate: invoice.invoiceDate,
        dueDate: invoice.dueDate,
        poReference: invoice.poReference ?? "",
        endClient: invoice.endClient ?? "",
        description: invoice.description,
        description2: invoice.description2 ?? "",
        billingType:
          invoice.lineItems && invoice.lineItems.length > 0
            ? "items"
            : invoice.hours != null && invoice.rate != null
              ? "hours"
              : "amount",
        amountExVat: String(invoice.amountExVat),
        hours: invoice.hours != null ? String(invoice.hours) : "",
        rate: invoice.rate != null ? String(invoice.rate) : "",
        payrollHours: invoice.payrollHours != null ? String(invoice.payrollHours) : "",
        payrollRate: invoice.payrollRate != null ? String(invoice.payrollRate) : "",
        vatIncluded: invoice.vatIncluded,
        vatRate: String(invoice.vatRate),
        vatMode: invoice.vatMode ?? "full",
        // Frozen value if already saved (> 0). A payroll-split invoice falls back to
        // its payroll value (never to "all payments so far"); other legacy rows (missing
        // OR 0) fall back to what has been paid so far, so the field is prefilled.
        vatPaidBefore: String(
          invoice.vatPaidBefore ||
            (invoice.payrollHours && invoice.payrollRate
              ? round2(invoice.payrollHours * invoice.payrollRate)
              : paidForInvoice(invoice.id, data.payments)),
        ),
        paymentTerms: invoice.paymentTerms,
        notes: invoice.notes ?? "",
        lineItems:
          invoice.lineItems && invoice.lineItems.length > 0
            ? invoice.lineItems.map((li) => ({
                key: li.id,
                description: li.description,
                quantity: String(li.quantity),
                unitPrice: String(li.unitPrice),
                isHours: li.isHours ?? false,
              }))
            : [],
        approved: invoice.approved,
        originalInvoiceId: invoice.originalInvoiceId,
        hoursEntryId: "",
      });
      return;
    }
    const client = (id: string) => data.clients.find((c) => c.id === id);
    const nextNumberFor = (clientId: string) => nextInvoiceNumberFor(data, clientId);
    const start = today();
    if (duplicateFrom) {
      const suggestedNumber = nextNumberFor(duplicateFrom.clientId);
      setForm({
        ...blank,
        number: suggestedNumber,
        clientId: duplicateFrom.clientId,
        invoiceDate: start,
        dueDate: plusDays(start, 30),
        poReference: duplicateFrom.poReference ?? "",
        endClient: duplicateFrom.endClient ?? "",
        description: duplicateFrom.description,
        description2: duplicateFrom.description2 ?? "",
        billingType:
          duplicateFrom.lineItems && duplicateFrom.lineItems.length > 0
            ? "items"
            : duplicateFrom.hours != null && duplicateFrom.rate != null
              ? "hours"
              : "amount",
        amountExVat: String(duplicateFrom.amountExVat),
        hours: duplicateFrom.hours != null ? String(duplicateFrom.hours) : "",
        rate: duplicateFrom.rate != null ? String(duplicateFrom.rate) : "",
        payrollHours: duplicateFrom.payrollHours != null ? String(duplicateFrom.payrollHours) : "",
        payrollRate: duplicateFrom.payrollRate != null ? String(duplicateFrom.payrollRate) : "",
        vatIncluded: duplicateFrom.vatIncluded,
        vatRate: String(duplicateFrom.vatRate),
        vatMode: duplicateFrom.vatMode ?? "full",
        vatPaidBefore: "",
        paymentTerms: duplicateFrom.paymentTerms,
        notes: duplicateFrom.notes ?? "",
        // Copy is a starting point for a new, independent invoice — never
        // copies payments (there's nothing to copy: this is a fresh row),
        // and is not linked back to the invoice it was copied from.
        lineItems:
          duplicateFrom.lineItems && duplicateFrom.lineItems.length > 0
            ? duplicateFrom.lineItems.map((li) => ({
                key: Math.random().toString(36).slice(2),
                description: li.description,
                quantity: String(li.quantity),
                unitPrice: String(li.unitPrice),
                isHours: li.isHours ?? false,
              }))
            : [],
      });
      return;
    }
    if (additionalFor) {
      // An Additional Invoice is a wholly new, independently-tracked
      // invoice — own number, own line items, own VAT setting, own payment
      // tracking — that only references the original for traceability.
      const suggestedNumber = nextNumberFor(additionalFor.clientId);
      setForm({
        ...blank,
        number: suggestedNumber,
        clientId: additionalFor.clientId,
        invoiceDate: start,
        dueDate: plusDays(start, 30),
        poReference: additionalFor.poReference ?? "",
        endClient: additionalFor.endClient ?? "",
        vatRate: String(data.settings.defaultVatRate),
        paymentTerms: additionalFor.paymentTerms,
        originalInvoiceId: additionalFor.id,
      });
      return;
    }
    const startClientId = defaultClientId ?? "";
    const startClient = data.clients.find((c) => c.id === startClientId);
    const suggestedNumber = nextNumberFor(startClientId);
    setForm({
      ...blank,
      number: suggestedNumber,
      clientId: startClientId,
      invoiceDate: start,
      dueDate: plusDays(start, 30),
      vatRate: String(data.settings.defaultVatRate),
      rate: startClient?.rate != null ? String(startClient.rate) : "",
    });
    // Intentionally keyed on ids only: see the note above the effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, invoice?.id, duplicateFrom?.id, additionalFor?.id, defaultClientId]);

  // Names already used as End Client for the selected client (suggestions only;
  // anything can still be typed).
  const endClientSuggestions = useMemo(
    () => endClientOptions(data.invoices, form.clientId).names,
    [data.invoices, form.clientId],
  );

  const set = <K extends keyof typeof blank>(key: K, value: (typeof blank)[K]) =>
    setForm((f) => ({ ...f, [key]: value }));

  const computedAmount = useMemo(() => {
    if (form.billingType === "hours") {
      return hoursInvoiceAmount({
        hours: Number(form.hours) || 0,
        rate: Number(form.rate) || 0,
        payrollHours: Number(form.payrollHours) || 0,
        payrollRate: Number(form.payrollRate) || 0,
      });
    }
    if (form.billingType === "items") {
      const sum = form.lineItems.reduce(
        (acc, li) => acc + (Number(li.quantity) || 0) * (Number(li.unitPrice) || 0),
        0,
      );
      return round2(sum);
    }
    return null;
  }, [
    form.billingType,
    form.hours,
    form.rate,
    form.payrollHours,
    form.payrollRate,
    form.lineItems,
  ]);

  // Payroll split only changes the AMOUNT (payroll hours x payroll rate + the rest x
  // rate). VAT stays entirely the person's choice: "VAT Included" on/off and "VAT
  // Basis" full/remaining work exactly as before. The only help given: while the VAT
  // basis is already "Remaining", keep "already paid before VAT" in step with the
  // payroll value (it can still be overtyped).
  const setSplit = (patch: Partial<typeof blank>) =>
    setForm((f) => {
      const next = { ...f, ...patch };
      const pH = Number(next.payrollHours) || 0;
      const pR = Number(next.payrollRate) || 0;
      if (next.billingType === "hours" && next.vatMode === "remaining" && pH > 0 && pR > 0) {
        next.vatPaidBefore = String(round2(pH * pR));
      }
      return next;
    });

  const preview = useMemo(() => {
    const draft = {
      amountExVat:
        form.billingType === "hours" || form.billingType === "items"
          ? (computedAmount ?? 0)
          : Number(form.amountExVat) || 0,
      vatIncluded: form.vatIncluded,
      vatRate: Number(form.vatRate) || 0,
      vatMode: form.vatMode,
      vatPaidBefore: form.vatMode === "remaining" ? Number(form.vatPaidBefore) || 0 : undefined,
    } as Invoice;
    return { ex: draft.amountExVat, vat: vatAmount(draft), total: amountIncVat(draft) };
  }, [
    form.billingType,
    form.amountExVat,
    computedAmount,
    form.vatIncluded,
    form.vatRate,
    form.vatMode,
    form.vatPaidBefore,
  ]);

  const setLineItem = (key: string, patch: Partial<LineItemForm>) =>
    setForm((f) => ({
      ...f,
      lineItems: f.lineItems.map((li) => (li.key === key ? { ...li, ...patch } : li)),
    }));

  const addLineItem = () =>
    setForm((f) => ({ ...f, lineItems: [...f.lineItems, blankLineItem()] }));

  const removeLineItem = (key: string) =>
    setForm((f) => ({ ...f, lineItems: f.lineItems.filter((li) => li.key !== key) }));

  const fail = (message: string): void => {
    toast.error(message);
  };

  const buildPayload = () => {
    if (!form.number.trim()) return fail("Invoice number is required.");
    if (!form.clientId) return fail("Select a client for this invoice.");
    if (!form.invoiceDate || !form.dueDate) return fail("Invoice and due dates are required.");

    let amount: number;
    let hours: number | undefined;
    let rate: number | undefined;
    let lineItemsPayload:
      | {
          id: string;
          invoiceId: string;
          amountExVat: number;
          description: string;
          quantity: number;
          unitPrice: number;
          orderIndex: number;
          isHours: boolean;
        }[]
      | undefined;

    if (form.billingType === "hours") {
      hours = Number(form.hours);
      rate = Number(form.rate);
      if (!Number.isFinite(hours) || hours <= 0) return fail("Enter hours greater than zero.");
      if (!Number.isFinite(rate) || rate <= 0) return fail("Enter a rate greater than zero.");
      const pH = Number(form.payrollHours) || 0;
      const pR = Number(form.payrollRate) || 0;
      if (pH > 0 && pR <= 0) return fail("Enter the payroll rate for the payroll hours.");
      if (pH > hours) return fail("Payroll hours cannot be more than the total hours.");
      amount = hoursInvoiceAmount({ hours, rate, payrollHours: pH, payrollRate: pR });
    } else if (form.billingType === "items") {
      if (form.lineItems.length === 0) return fail("Add at least one line item.");
      lineItemsPayload = form.lineItems.map((li, i) => {
        const quantity = Number(li.quantity) || 0;
        const unitPrice = Number(li.unitPrice) || 0;
        return {
          id: li.key,
          invoiceId: invoice?.id ?? "",
          amountExVat: round2(quantity * unitPrice),
          description: li.description.trim(),
          quantity,
          unitPrice,
          orderIndex: i,
          isHours: li.isHours,
        };
      });
      if (lineItemsPayload.some((li) => !li.description))
        return fail("Every line item needs a description.");
      if (lineItemsPayload.every((li) => li.quantity * li.unitPrice === 0))
        return fail("Enter a quantity and unit price for at least one line item.");
      amount = round2(lineItemsPayload.reduce((sum, li) => sum + li.quantity * li.unitPrice, 0));
    } else {
      amount = Number(form.amountExVat);
      if (!Number.isFinite(amount) || amount <= 0)
        return fail("Enter an amount greater than zero.");
    }

    // Scoped duplicate check: the same invoice number is fine across
    // different billing companies/clients (per the business workflow) — we
    // only guard against two invoices with the same number under the same
    // billing company (or, for clients with no company set, the same
    // client), which is where a collision would actually be confusing.
    const companyIdFor = (clientId: string) =>
      data.clients.find((c) => c.id === clientId)?.companyId ?? null;
    const scopeKey = companyIdFor(form.clientId) ?? `client:${form.clientId}`;
    const duplicate = data.invoices.some((i) => {
      if (i.id === invoice?.id) return false;
      if (i.number.toLowerCase() !== form.number.trim().toLowerCase()) return false;
      const iScope = companyIdFor(i.clientId) ?? `client:${i.clientId}`;
      return iScope === scopeKey;
    });
    if (duplicate) return fail("That invoice number already exists for this company/client.");

    const payload = {
      autoNumber: !invoice && form.number.trim() === nextInvoiceNumberFor(data, form.clientId),
      number: form.number.trim(),
      clientId: form.clientId,
      invoiceDate: form.invoiceDate,
      dueDate: form.dueDate,
      poReference: form.poReference.trim(),
      endClient: form.endClient.trim(),
      description: form.description.trim(),
      description2: form.description2.trim(),
      amountExVat: amount,
      // 0 (not undefined) so switching away from Hours x Rate really clears them server-side.
      hours: hours ?? 0,
      rate: rate ?? 0,
      // 0 (not undefined) so removing the split on edit really clears it server-side.
      payrollHours:
        form.billingType === "hours" && Number(form.payrollRate) > 0
          ? Math.max(0, Number(form.payrollHours) || 0)
          : 0,
      payrollRate:
        form.billingType === "hours" && Number(form.payrollHours) > 0
          ? Math.max(0, Number(form.payrollRate) || 0)
          : 0,
      vatIncluded: form.vatIncluded,
      vatRate: form.vatIncluded ? Number(form.vatRate) || 0 : 0,
      vatMode: form.vatMode,
      vatPaidBefore:
        form.vatIncluded && form.vatMode === "remaining"
          ? round2(Math.max(0, Number(form.vatPaidBefore) || 0))
          : undefined,
      paymentTerms: form.paymentTerms,
      notes: form.notes,
      // On edit, an empty list (not undefined) tells the server to delete the old line items when
      // the invoice was switched to Hours or Fixed Amount. undefined would leave them in place.
      lineItems: lineItemsPayload ?? (invoice ? [] : undefined),
      approved: form.approved,
      originalInvoiceId: form.originalInvoiceId,
    };
    return payload;
  };

  // Step 1: validate the form and move to the read-only review screen.
  // Nothing is written to the database yet.
  const goToReview = (): void => {
    if (submitting) return;
    const payload = buildPayload();
    if (!payload) return;
    setStep("review");
  };

  // Step 2: the user confirms from the review screen — only now do we
  // actually create/update the invoice. `submitting` is set immediately so
  // repeated clicks on Confirm can't create duplicate invoices.
  const confirmCreate = async (): Promise<void> => {
    if (submitting) return;
    const payload = buildPayload();
    if (!payload) {
      // Something about the form became invalid since Review was opened
      // (e.g. the client list changed) — send the user back to fix it.
      setStep("form");
      return;
    }
    setSubmitting(true);
    try {
      // Wait for the server: only say "saved" when it really was saved.
      if (invoice) {
        await updateInvoice(invoice.id, payload);
        toast.success("Invoice updated.");
      } else {
        await addInvoice(payload, form.hoursEntryId || undefined);
        toast.success(additionalFor ? "Additional invoice created." : "Invoice added.");
      }
      onOpenChange(false);
    } catch (err) {
      // Keep the dialog open so nothing typed is lost, and show the real reason.
      toast.error(errorMessage(err, "The invoice could not be saved. Please try again."));
      setSubmitting(false);
    }
  };

  const selectedClient = data.clients.find((c) => c.id === form.clientId);
  const pickClient = (v: string) => {
    setForm((f) => {
      const clientRate = data.clients.find((c) => c.id === v)?.rate;
      const shouldPrefillRate = f.billingType === "hours" && !f.rate && clientRate != null;
      // A brand-new invoice still carrying the auto-suggested number
      // follows the newly picked client's company; a number the
      // person typed (or any edit/additional invoice) is left alone.
      const numberWasAuto =
        !invoice && !additionalFor && f.number === nextInvoiceNumberFor(data, f.clientId);
      return {
        ...f,
        clientId: v,
        number: numberWasAuto ? nextInvoiceNumberFor(data, v) : f.number,
        rate: shouldPrefillRate ? String(clientRate) : f.rate,
        // The picked Hours entry belonged to the old client — clear it.
        hoursEntryId: "",
      };
    });
    setClientSearch("");
  };
  const clientMatches = useMemo(() => {
    const needle = clientSearch.trim().toLowerCase();
    if (!needle) return [];
    return data.clients
      .filter((c) => `${c.company ?? ""} ${c.name ?? ""}`.toLowerCase().includes(needle))
      .slice(0, 8);
  }, [data.clients, clientSearch]);
  /** Billing company (Companies page) this client is saved under, if any. */
  const billingCompanyOf = (clientId: string): string => {
    const co = data.clients.find((c) => c.id === clientId)?.companyId;
    return co ? (data.companies.find((x) => x.id === co)?.name ?? "") : "";
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-3xl">
        <DialogHeader>
          <DialogTitle className="text-base">
            {step === "review"
              ? "Review Invoice"
              : invoice
                ? "Edit Invoice"
                : additionalFor
                  ? `Additional Invoice (Ref. ${additionalFor.number})`
                  : "Create Invoice"}
          </DialogTitle>
          <DialogDescription className="text-xs">
            {step === "review"
              ? "Check the details below, then confirm to create the invoice. Go back to make changes."
              : additionalFor
                ? "A separate, independent invoice with its own number, lines, VAT and payments — it references the original but never changes it."
                : "Enter the invoice details. VAT and totals are calculated from the amount."}
          </DialogDescription>
        </DialogHeader>

        {step === "review" ? (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-sm border border-border p-4 text-[13px] sm:grid-cols-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Invoice Number
                </p>
                <p className="font-medium">{form.number.trim() || "—"}</p>
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Client
                </p>
                <p className="font-medium">
                  {selectedClient?.company || selectedClient?.name || "—"}
                </p>
                {selectedClient && billingCompanyOf(selectedClient.id) ? (
                  <p className="text-[11px] text-muted-foreground">
                    Company: {billingCompanyOf(selectedClient.id)}
                  </p>
                ) : null}
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Invoice Date
                </p>
                <p>{formatDate(form.invoiceDate)}</p>
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Due Date
                </p>
                <p>{formatDate(form.dueDate)}</p>
              </div>
              {form.poReference ? (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    PO / Reference
                  </p>
                  <p>{form.poReference}</p>
                </div>
              ) : null}
              {form.endClient.trim() ? (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    End Client
                  </p>
                  <p>{form.endClient.trim()}</p>
                </div>
              ) : null}
              {additionalFor ? (
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Additional invoice for
                  </p>
                  <p>{additionalFor.number}</p>
                </div>
              ) : null}
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  Approval Status
                </p>
                <p>{form.approved ? "Approved" : "Unapproved"}</p>
              </div>
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                  VAT
                </p>
                <p>
                  {form.vatIncluded
                    ? `${form.vatRate}% (${form.vatMode === "remaining" ? "on remaining balance" : "on full amount"})`
                    : "Not applied"}
                </p>
              </div>
              {form.description ? (
                <div className="sm:col-span-2">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Description
                  </p>
                  <p>{form.description}</p>
                  {form.description2.trim() ? <p>{form.description2}</p> : null}
                </div>
              ) : null}
              {form.billingType === "items" && form.lineItems.length > 0 ? (
                <div className="sm:col-span-2 space-y-1">
                  <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    Line Items
                  </p>
                  {form.lineItems.map((li) => (
                    <div key={li.key} className="flex justify-between gap-2">
                      <span>{li.description || "—"}</span>
                      <span className="num">
                        {li.quantity} × {formatMoney(Number(li.unitPrice) || 0)} ={" "}
                        {formatMoney((Number(li.quantity) || 0) * (Number(li.unitPrice) || 0))}
                      </span>
                    </div>
                  ))}
                </div>
              ) : null}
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
                  Amount inc VAT
                </p>
                <p className="num text-[15px] font-semibold">{formatMoney(preview.total)}</p>
              </div>
            </div>

            <DialogFooter>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setStep("form")}
                disabled={submitting}
              >
                Back
              </Button>
              <Button size="sm" onClick={confirmCreate} disabled={submitting}>
                {submitting ? "Saving…" : invoice ? "Confirm Changes" : "Confirm & Create Invoice"}
              </Button>
            </DialogFooter>
          </div>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field
                label="Invoice Number"
                htmlFor="inv-number"
                hint="Prefix and number are both freely editable."
              >
                <Input
                  id="inv-number"
                  value={form.number}
                  onChange={(e) => set("number", e.target.value)}
                />
              </Field>
              <Field
                label="Client"
                hint={
                  selectedClient
                    ? `Billing company: ${billingCompanyOf(selectedClient.id) || "— not set"}`
                    : undefined
                }
              >
                {selectedClient ? (
                  <div className="flex items-center justify-between gap-2 rounded-md border border-border px-3 py-2 text-[13px]">
                    <span className="truncate">
                      {selectedClient.company}
                      {selectedClient.name ? ` — ${selectedClient.name}` : ""}
                    </span>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setForm((f) => ({ ...f, clientId: "", hoursEntryId: "" }));
                        setClientSearch("");
                      }}
                    >
                      Change
                    </Button>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <Input
                      value={clientSearch}
                      onChange={(e) => setClientSearch(e.target.value)}
                      placeholder="Search client…"
                      aria-label="Search client"
                      autoComplete="off"
                    />
                    {clientSearch.trim() ? (
                      <div className="max-h-48 overflow-y-auto rounded-md border border-border">
                        {clientMatches.length === 0 ? (
                          <p className="px-3 py-2 text-[12px] text-muted-foreground">
                            No client found.
                          </p>
                        ) : (
                          clientMatches.map((c) => (
                            <button
                              key={c.id}
                              type="button"
                              onClick={() => pickClient(c.id)}
                              className="block w-full px-3 py-2 text-left text-[13px] hover:bg-accent"
                            >
                              {c.company}
                              {c.name ? ` — ${c.name}` : ""}
                            </button>
                          ))
                        )}
                      </div>
                    ) : null}
                  </div>
                )}
              </Field>
              <Field label="Invoice Date" htmlFor="inv-date">
                <Input
                  id="inv-date"
                  type="date"
                  value={form.invoiceDate}
                  onChange={(e) => set("invoiceDate", e.target.value)}
                />
              </Field>
              <Field label="Due Date" htmlFor="inv-due">
                <Input
                  id="inv-due"
                  type="date"
                  value={form.dueDate}
                  onChange={(e) => set("dueDate", e.target.value)}
                />
              </Field>
              <Field
                label="PO / Reference"
                htmlFor="inv-po"
                hint="Client's purchase order or reference number, if any."
              >
                <Input
                  id="inv-po"
                  value={form.poReference}
                  onChange={(e) => set("poReference", e.target.value)}
                />
              </Field>
              <Field
                label="End Client (optional)"
                htmlFor="inv-end-client"
                hint="Who this invoice is really for, when one client account carries several. Leave empty if not needed."
              >
                <Input
                  id="inv-end-client"
                  list="inv-end-client-options"
                  value={form.endClient}
                  onChange={(e) => set("endClient", e.target.value)}
                  placeholder="e.g. Site / end customer name"
                  autoComplete="off"
                />
                <datalist id="inv-end-client-options">
                  {endClientSuggestions.map((n) => (
                    <option key={n} value={n} />
                  ))}
                </datalist>
              </Field>
              <Field label="Description" htmlFor="inv-desc" className="sm:col-span-2">
                <Input
                  id="inv-desc"
                  value={form.description}
                  onChange={(e) => set("description", e.target.value)}
                  placeholder="Services supplied"
                />
              </Field>
              <Field
                label="Second Description (optional)"
                htmlFor="inv-desc2"
                hint="Printed under the main description. Works with Fixed Amount, Hours × Rate and Line Items."
                className="sm:col-span-2"
              >
                <Textarea
                  id="inv-desc2"
                  rows={2}
                  value={form.description2}
                  onChange={(e) => set("description2", e.target.value)}
                  placeholder="Extra detail, e.g. site, period or job reference"
                />
              </Field>
              <Field label="Billing Type" className="sm:col-span-2">
                <Select
                  value={form.billingType}
                  onValueChange={(v) => set("billingType", v as BillingType)}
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
                          onChange={(e) => setLineItem(li.key, { description: e.target.value })}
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
                          title="Tick if this line's Qty is a number of hours. Ticked lines add up to the invoice's Total Hrs."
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
                  <Button variant="outline" size="sm" onClick={addLineItem}>
                    + Add Line Item
                  </Button>
                  <Field
                    label="Amount ex VAT (£)"
                    hint="Calculated automatically as the sum of line items."
                  >
                    <Input readOnly disabled value={formatMoney(computedAmount ?? 0)} />
                  </Field>
                </div>
              ) : form.billingType === "hours" ? (
                <>
                  {!invoice ? (
                    <Field
                      label="Link to Hours Entry"
                      htmlFor="inv-hours-entry"
                      className="sm:col-span-2"
                      hint="Picking an entry fills Hours & Rate from it and marks that entry as invoiced."
                    >
                      <Select
                        value={form.hoursEntryId || "none"}
                        onValueChange={(v) => {
                          if (v === "none") {
                            setForm((f) => ({ ...f, hoursEntryId: "" }));
                            return;
                          }
                          const entry = data.hours.find((h) => h.id === v);
                          setForm((f) => ({
                            ...f,
                            hoursEntryId: v,
                            hours: entry ? String(entry.totalHours) : f.hours,
                            rate: entry ? String(entry.rate) : f.rate,
                            // Payroll split comes across too, so the invoice is
                            // priced exactly like the Hours entry.
                            payrollHours:
                              entry && entry.payrollHours > 0
                                ? String(entry.payrollHours)
                                : f.payrollHours,
                            payrollRate:
                              entry && (entry.payrollRate ?? 0) > 0
                                ? String(entry.payrollRate)
                                : f.payrollRate,
                          }));
                          if (entry) setSplit({});
                        }}
                      >
                        <SelectTrigger id="inv-hours-entry">
                          <SelectValue placeholder="Not linked — enter hours manually" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="none">Not linked — enter hours manually</SelectItem>
                          {data.hours
                            .filter((h) => h.clientId === form.clientId && !h.invoiceId)
                            .sort((a, b) => b.month.localeCompare(a.month))
                            .map((h) => (
                              <SelectItem key={h.id} value={h.id}>
                                {h.month} — {h.totalHours}h @ £{h.rate}/hr
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </Field>
                  ) : null}
                  <Field label="Hours" htmlFor="inv-hours">
                    <Input
                      id="inv-hours"
                      type="number"
                      min="0"
                      step="0.25"
                      value={form.hours}
                      onChange={(e) => set("hours", e.target.value)}
                    />
                  </Field>
                  <Field label="Rate (£/hr)" htmlFor="inv-rate">
                    <Input
                      id="inv-rate"
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.rate}
                      onChange={(e) => set("rate", e.target.value)}
                    />
                  </Field>
                  <Field
                    label="Payroll Hours (optional)"
                    htmlFor="inv-payroll-hours"
                    hint="Hours already paid through payroll. Leave blank for a normal single-rate invoice."
                  >
                    <Input
                      id="inv-payroll-hours"
                      type="number"
                      min="0"
                      step="0.25"
                      value={form.payrollHours}
                      onChange={(e) => setSplit({ payrollHours: e.target.value })}
                    />
                  </Field>
                  <Field
                    label="Payroll Rate (£/hr)"
                    htmlFor="inv-payroll-rate"
                    hint="Rate the payroll hours are valued at. The Rate above is then used only for the remaining hours."
                  >
                    <Input
                      id="inv-payroll-rate"
                      type="number"
                      min="0"
                      step="0.01"
                      value={form.payrollRate}
                      onChange={(e) => setSplit({ payrollRate: e.target.value })}
                    />
                  </Field>
                  {Number(form.payrollHours) > 0 && Number(form.payrollRate) > 0 ? (
                    <div className="rounded-sm border border-border bg-surface-muted px-4 py-3 text-[12.5px] sm:col-span-2">
                      <p>
                        Payroll: {formatHours(Number(form.payrollHours))} h × £{form.payrollRate} ={" "}
                        <span className="num font-semibold">
                          {formatMoney(
                            round2(Number(form.payrollHours) * Number(form.payrollRate)),
                          )}
                        </span>{" "}
                        (payroll part)
                      </p>
                      <p>
                        Remaining:{" "}
                        {formatHours(
                          Math.max(0, (Number(form.hours) || 0) - Number(form.payrollHours)),
                        )}{" "}
                        h × £{form.rate || 0} ={" "}
                        <span className="num font-semibold">
                          {formatMoney(
                            round2(
                              Math.max(0, (Number(form.hours) || 0) - Number(form.payrollHours)) *
                                (Number(form.rate) || 0),
                            ),
                          )}
                        </span>{" "}
                        (remaining part)
                      </p>
                    </div>
                  ) : null}
                  <Field
                    label="Amount ex VAT (£)"
                    hint="Calculated automatically from Hours × Rate (payroll part at payroll rate, if set). VAT is separate: use the VAT switch and VAT Basis below."
                    className="sm:col-span-2"
                  >
                    <Input readOnly disabled value={formatMoney(computedAmount ?? 0)} />
                  </Field>
                  {invoice
                    ? (() => {
                        const dialogPaid = paidForInvoice(invoice.id, data.payments);
                        const dialogHours = invoiceHoursDisplay(
                          invoice,
                          data.subcontracts,
                          dialogPaid,
                          amountIncVat(invoice, dialogPaid),
                        );
                        return (
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 rounded-sm border border-border bg-surface-muted px-4 py-3 sm:col-span-2">
                            <div>
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                Total Hours
                              </p>
                              <p className="num text-[15px] font-semibold">
                                {formatHours(invoice.hours ?? 0)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                Processed Hours
                              </p>
                              <p className="num text-[15px] font-semibold">
                                {formatHours(dialogHours.processed)}
                              </p>
                            </div>
                            <div>
                              <p className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                Remaining Hours
                              </p>
                              <p className="num text-[15px] font-semibold">
                                {formatHours(dialogHours.remaining)}
                              </p>
                            </div>
                          </div>
                        );
                      })()
                    : null}
                </>
              ) : (
                <Field label="Amount ex VAT (£)" htmlFor="inv-amount">
                  <Input
                    id="inv-amount"
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.amountExVat}
                    onChange={(e) => set("amountExVat", e.target.value)}
                  />
                </Field>
              )}
              <Field label="VAT Rate (%)" htmlFor="inv-vat-rate">
                <Input
                  id="inv-vat-rate"
                  type="number"
                  min="0"
                  step="0.5"
                  disabled={!form.vatIncluded}
                  value={form.vatRate}
                  onChange={(e) => set("vatRate", e.target.value)}
                />
              </Field>
              <Field label="VAT Included" hint="Turn off for zero-rated or VAT-exempt invoices.">
                <div className="flex h-9 items-center gap-2">
                  <Switch
                    checked={form.vatIncluded}
                    onCheckedChange={(v) => set("vatIncluded", v)}
                    id="inv-vat"
                  />
                  <span className="text-[13px] text-muted-foreground">
                    {form.vatIncluded ? "VAT applied" : "No VAT"}
                  </span>
                </div>
              </Field>
              <Field
                label="VAT Basis"
                hint="On remaining balance: VAT is charged only on what's still unpaid, never retroactively on amounts already paid."
                className="sm:col-span-2"
              >
                <Select
                  value={form.vatMode}
                  onValueChange={(v) => {
                    const mode = v as VatMode;
                    setForm((f) => {
                      const next = { ...f, vatMode: mode };
                      const pH = Number(f.payrollHours) || 0;
                      const pR = Number(f.payrollRate) || 0;
                      // Choosing "Remaining" on a payroll-split invoice: prefill the
                      // already-paid amount with the payroll value if still empty.
                      if (mode === "remaining" && pH > 0 && pR > 0 && !Number(f.vatPaidBefore)) {
                        next.vatPaidBefore = String(round2(pH * pR));
                      }
                      return next;
                    });
                  }}
                  disabled={!form.vatIncluded}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="full">Full invoice amount</SelectItem>
                    <SelectItem value="remaining">Remaining (unpaid) balance</SelectItem>
                  </SelectContent>
                </Select>
              </Field>
              {form.vatIncluded && form.vatMode === "remaining" ? (
                <Field
                  label="Already paid before VAT (ex VAT)"
                  hint="e.g. the payroll payment. VAT is charged only on (invoice amount − this), and this base stays fixed when later payments are added."
                  htmlFor="inv-vat-paid-before"
                  className="sm:col-span-2"
                >
                  <Input
                    id="inv-vat-paid-before"
                    type="number"
                    min="0"
                    step="0.01"
                    value={form.vatPaidBefore}
                    onChange={(e) => set("vatPaidBefore", e.target.value)}
                  />
                </Field>
              ) : null}
              <Field
                label="Approval Status"
                hint="Separate from payment status — used for internal sign-off."
              >
                <div className="flex h-9 items-center gap-2">
                  <Switch
                    checked={form.approved}
                    onCheckedChange={(v) => set("approved", v)}
                    id="inv-approved"
                  />
                  <span className="text-[13px] text-muted-foreground">
                    {form.approved ? "Approved" : "Unapproved"}
                  </span>
                </div>
              </Field>
              <Field label="Payment Terms">
                <Select value={form.paymentTerms} onValueChange={(v) => set("paymentTerms", v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {["On receipt", "7 days", "14 days", "30 days", "45 days", "60 days"].map(
                      (t) => (
                        <SelectItem key={t} value={t}>
                          {t}
                        </SelectItem>
                      ),
                    )}
                  </SelectContent>
                </Select>
              </Field>
              <Field
                label="Notes (internal, not printed)"
                htmlFor="inv-notes"
                className="sm:col-span-2"
              >
                <Textarea
                  id="inv-notes"
                  rows={2}
                  value={form.notes}
                  onChange={(e) => set("notes", e.target.value)}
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
                  Amount inc VAT
                </p>
                <p className="num text-[15px] font-semibold">{formatMoney(preview.total)}</p>
              </div>
            </div>

            <DialogFooter>
              <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button size="sm" onClick={goToReview} disabled={submitting}>
                Review
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
