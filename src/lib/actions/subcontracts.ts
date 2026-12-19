import { createServerFn } from "@tanstack/react-start";
import { and, eq, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../server/db";
import { invoices, invoiceLineItems, subcontractEntries } from "../../../drizzle/schema";
import { requirePermission } from "../server/auth";
import { uid } from "../server/id";
import { stripNulls, stripNullsAll } from "../server/normalize";
import { recordActivity, changedFieldsSummary } from "../server/activity";

/**
 * Server-side guard for "Remaining Hours = Invoice Total Hours − Total Hours
 * Already Processed Through Subcontractor Entries" — the actual source of
 * truth, so a request that skips the frontend form (or a stale UI) can never
 * push an invoice's processed hours past its total or negative. Mirrors
 * calc.ts:remainingInvoiceHours, but computed here against the database
 * directly rather than a client-supplied list.
 *
 * Invoices that don't track hours at all (`hours` is null and no line item is ticked
 * as "Hours" — Fixed Amount billing, or Line Items without an hours line) have nothing
 * to cap, so this is a no-op for them.
 * `excludeEntryId` is passed on update so the entry being edited isn't
 * counted against its own old value.
 */
async function assertWithinRemainingHours(
  invoiceId: string,
  hoursProceed: number,
  excludeEntryId?: string,
): Promise<void> {
  const [invoice] = await db
    .select({ id: invoices.id, hours: invoices.hours, number: invoices.number })
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), isNull(invoices.deletedAt)));

  if (!invoice) throw new Error("The selected invoice could not be found.");
  // Total hours: the invoice's own hours, or (Line Items billing) the lines ticked as "Hours".
  let totalHours = invoice.hours;
  if (totalHours == null) {
    const [lineRow] = await db
      .select({
        hours: sql<number>`coalesce(sum(${invoiceLineItems.quantity}), 0)`.mapWith(Number),
      })
      .from(invoiceLineItems)
      .where(and(eq(invoiceLineItems.invoiceId, invoiceId), eq(invoiceLineItems.isHours, true)));
    const fromLines = lineRow?.hours ?? 0;
    if (fromLines <= 0) return; // This invoice doesn't track hours.
    totalHours = fromLines;
  }

  const [processedRow] = await db
    .select({
      processed: sql<number>`coalesce(sum(${subcontractEntries.hoursProceed}), 0)`.mapWith(Number),
    })
    .from(subcontractEntries)
    .where(
      and(
        eq(subcontractEntries.invoiceId, invoiceId),
        isNull(subcontractEntries.deletedAt),
        excludeEntryId ? ne(subcontractEntries.id, excludeEntryId) : undefined,
      ),
    );
  const processed = processedRow?.processed ?? 0;

  const remaining = Math.max(0, Math.round((totalHours - processed) * 100) / 100);
  if (hoursProceed > remaining + 0.004) {
    throw new Error(
      `Only ${remaining} remaining hour(s) on invoice ${invoice.number} — cannot process ${hoursProceed}.`,
    );
  }
}

const subcontractInput = z.object({
  month: z.string().min(1),
  // Exactly one of clientId / companyId is used (checked in `ownerOf`); the other is "" or absent.
  clientId: z.string().optional(),
  companyId: z.string().optional(),
  invoiceId: z.string().optional(),
  subcontractorName: z.string().min(1),
  hoursProceed: z.number().default(0),
  rate: z.number().default(0),
  description: z.string().optional(),
  reference: z.string().optional(),
  invoiceDate: z.string().optional(),
  dueDate: z.string().optional(),
  invoiceNumber: z.string().optional(),
  notes: z.string().optional(),
  vatIncluded: z.boolean().default(false),
  vatRate: z.number().default(0),
});

/** Resolves who an entry belongs to: a client or one of our companies — never both, never neither. */
function ownerOf(input: { clientId?: string | undefined; companyId?: string | undefined }) {
  const clientId = input.clientId?.trim() || null;
  const companyId = input.companyId?.trim() || null;
  if ((clientId ? 1 : 0) + (companyId ? 1 : 0) !== 1) {
    throw new Error("Choose either a client or a company for this entry.");
  }
  return { clientId, companyId };
}

export const listSubcontracts = createServerFn({ method: "GET" }).handler(async () => {
  await requirePermission("subcontracting", "view");
  return stripNullsAll(
    await db
      .select()
      .from(subcontractEntries)
      .where(isNull(subcontractEntries.deletedAt))
      .orderBy(subcontractEntries.month),
  );
});

export const addSubcontract = createServerFn({ method: "POST" })
  .validator(subcontractInput)
  .handler(async ({ data }) => {
    const actor = await requirePermission("subcontracting", "create");
    const owner = ownerOf(data);
    // Company entries are not tied to a client invoice, so there is no invoice-hours cap.
    const invoiceId = owner.companyId ? null : data.invoiceId || null;
    if (invoiceId) {
      await assertWithinRemainingHours(invoiceId, data.hoursProceed);
    }
    const [row] = await db
      .insert(subcontractEntries)
      .values({ id: uid("sc"), ...data, ...owner, invoiceId })
      .returning();
    if (row) {
      await recordActivity({
        actor,
        action: "created",
        module: "subcontracting",
        entityId: row.id,
        label: `Subcontract — ${row.subcontractorName} · ${row.month}`,
      });
    }
    return row && stripNulls(row);
  });

export const updateSubcontract = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string(), patch: subcontractInput.partial() }))
  .handler(async ({ data }) => {
    const actor = await requirePermission("subcontracting", "edit");

    // Changing who the entry belongs to: the form always sends both fields, one of them empty.
    const ownerTouched = data.patch.clientId !== undefined || data.patch.companyId !== undefined;
    const owner = ownerTouched ? ownerOf(data.patch) : null;
    const { clientId: _clientId, companyId: _companyId, ...rest } = data.patch;
    const patch = {
      ...rest,
      ...(owner ? { ...owner, ...(owner.companyId ? { invoiceId: null } : {}) } : {}),
    };

    // hoursProceed and/or invoiceId may not both be present in a partial
    // patch — fall back to the entry's current saved values for whichever
    // side of the check isn't being changed this time.
    if (
      !owner?.companyId &&
      (data.patch.invoiceId !== undefined || data.patch.hoursProceed !== undefined)
    ) {
      const [current] = await db
        .select({
          invoiceId: subcontractEntries.invoiceId,
          hoursProceed: subcontractEntries.hoursProceed,
        })
        .from(subcontractEntries)
        .where(eq(subcontractEntries.id, data.id));
      const invoiceId = data.patch.invoiceId ?? current?.invoiceId ?? undefined;
      const hoursProceed = data.patch.hoursProceed ?? current?.hoursProceed ?? 0;
      if (invoiceId) {
        await assertWithinRemainingHours(invoiceId, hoursProceed, data.id);
      }
    }

    const [row] = await db
      .update(subcontractEntries)
      .set(patch)
      .where(eq(subcontractEntries.id, data.id))
      .returning();
    if (row) {
      await recordActivity({
        actor,
        action: "updated",
        module: "subcontracting",
        entityId: row.id,
        label: `Subcontract — ${row.subcontractorName} · ${row.month}`,
        details: changedFieldsSummary(data.patch),
      });
    }
    return row && stripNulls(row);
  });

export const deleteSubcontract = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const actor = await requirePermission("subcontracting", "delete");
    const [existing] = await db
      .select()
      .from(subcontractEntries)
      .where(eq(subcontractEntries.id, data.id))
      .limit(1);
    await db
      .update(subcontractEntries)
      .set({ deletedAt: new Date() })
      .where(eq(subcontractEntries.id, data.id));
    await recordActivity({
      actor,
      action: "deleted",
      module: "subcontracting",
      entityId: data.id,
      label: existing ? `Subcontract — ${existing.subcontractorName} · ${existing.month}` : data.id,
    });
    return { ok: true };
  });
