import { createServerFn } from "@tanstack/react-start";
import { eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { money, vatPercent, hoursAmount } from "../server/limits";
import { db, withTransaction } from "../server/db";
import { creditNotes, creditNoteLineItems } from "../../../drizzle/schema";
import { requirePermission } from "../server/auth";
import { hasPermission } from "../permissions";
import { uid } from "../server/id";
import { stripNulls, stripNullsAll } from "../server/normalize";
import { recordActivity, changedFieldsSummary } from "../server/activity";

const creditNoteLineItemInput = z.object({
  description: z.string().default(""),
  quantity: money.default(1),
  unitPrice: money.default(0),
  orderIndex: z.number().int().min(0).max(100000).default(0),
  // True when the quantity is a number of hours.
  isHours: z.boolean().optional(),
});

type LineItemInput = z.infer<typeof creditNoteLineItemInput>;

const round2 = (n: number) => Math.round(n * 100) / 100;

function sumLineItems(items: LineItemInput[]): number {
  return round2(items.reduce((sum, li) => sum + li.quantity * li.unitPrice, 0));
}

async function replaceLineItems(creditNoteId: string, items: LineItemInput[]) {
  await db.delete(creditNoteLineItems).where(eq(creditNoteLineItems.creditNoteId, creditNoteId));
  if (items.length > 0) {
    await db.insert(creditNoteLineItems).values(
      items.map((li, i) => ({
        id: uid("cli"),
        creditNoteId,
        description: li.description,
        quantity: li.quantity,
        unitPrice: li.unitPrice,
        amountExVat: round2(li.quantity * li.unitPrice),
        orderIndex: li.orderIndex ?? i,
        isHours: li.isHours ?? false,
      })),
    );
  }
}

const creditNoteInput = z.object({
  number: z.string().min(1),
  clientId: z.string().min(1),
  invoiceId: z.string().optional(),
  date: z.string().min(1),
  reason: z.string().default(""),
  // Optional; "" clears it (stored as NULL).
  description: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v.trim() || null)),
  // Optional second description; "" clears it (stored as NULL).
  description2: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v.trim() || null)),
  amountExVat: money,
  // 0 / missing-on-edit clears them (stored as NULL), so switching a credit note from
  // Hours x Rate to a fixed amount or line items really removes the hours and rate.
  hours: hoursAmount.optional().transform((v) => (v === undefined ? undefined : v > 0 ? v : null)),
  rate: money.optional().transform((v) => (v === undefined ? undefined : v > 0 ? v : null)),
  vatIncluded: z.boolean().default(false),
  vatRate: vatPercent.default(20),
  status: z.enum(["draft", "issued", "applied"]).default("draft"),
  // Approval status: needs the separate `approve` permission to change.
  approved: z.boolean().default(false),
  comments: z.string().optional(),
  // When present and not empty, amountExVat is recalculated server-side as the sum of
  // (quantity * unitPrice); the client-supplied amountExVat is ignored in that case.
  lineItems: z.array(creditNoteLineItemInput).optional(),
});

/** Amount ex VAT as the server works it out: line items win, then hours x rate, then the typed amount. */
function resolveAmount(
  lineItems: LineItemInput[] | undefined,
  hours: number | null | undefined,
  rate: number | null | undefined,
  typed: number | undefined,
): number | undefined {
  if (lineItems && lineItems.length > 0) return sumLineItems(lineItems);
  if (hours && rate) return round2(hours * rate);
  return typed;
}

export const listCreditNotes = createServerFn({ method: "GET" }).handler(async () => {
  await requirePermission("creditNotes", "view");
  const rows = stripNullsAll(
    await db
      .select()
      .from(creditNotes)
      .where(isNull(creditNotes.deletedAt))
      .orderBy(creditNotes.date),
  );
  const allLines = stripNullsAll(
    await db.select().from(creditNoteLineItems).orderBy(creditNoteLineItems.orderIndex),
  );
  const byNote = new Map<string, typeof allLines>();
  for (const li of allLines) {
    const list = byNote.get(li.creditNoteId) ?? [];
    list.push(li);
    byNote.set(li.creditNoteId, list);
  }
  return rows.map((n) => ({ ...n, lineItems: byNote.get(n.id) ?? [] }));
});

export const addCreditNote = createServerFn({ method: "POST" })
  .validator(creditNoteInput)
  .handler(async ({ data }) =>
    withTransaction(async () => {
      const actor = await requirePermission("creditNotes", "create");
      // `approved` is its own permission: create/edit alone must not be able to approve.
      if (data.approved) await requirePermission("creditNotes", "approve");
      const { lineItems, ...fields } = data;
      const amountExVat =
        resolveAmount(lineItems, fields.hours, fields.rate, fields.amountExVat) ??
        fields.amountExVat;
      const [row] = await db
        .insert(creditNotes)
        // "" (no linked invoice) must be stored as NULL, not '' — an empty string
        // fails the foreign key to invoices.id.
        .values({ id: uid("cn"), ...fields, amountExVat, invoiceId: fields.invoiceId || null })
        .returning();
      if (row) {
        if (lineItems) await replaceLineItems(row.id, lineItems);
        await recordActivity({
          actor,
          action: "created",
          module: "creditNotes",
          entityId: row.id,
          label: `Credit Note ${row.number}`,
        });
      }
      return row && stripNulls({ ...row, lineItems: lineItems ?? [] });
    }),
  );

export const updateCreditNote = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string(), patch: creditNoteInput.partial() }))
  .handler(async ({ data }) =>
    withTransaction(async () => {
      const actor = await requirePermission("creditNotes", "edit");
      const canApprove = hasPermission(actor.role, actor.permissions, "creditNotes", "approve");
      const { lineItems, ...patchFields } = data.patch;
      const [current] = await db.select().from(creditNotes).where(eq(creditNotes.id, data.id));
      if (!current || current.deletedAt) throw new Error("Credit note no longer exists.");

      // Changing the approval flag needs the separate `approve` permission.
      if (patchFields.approved !== undefined && patchFields.approved !== current.approved) {
        await requirePermission("creditNotes", "approve");
      }
      // Once approved, money fields are frozen for anyone who cannot approve.
      if (current.approved && !canApprove) {
        const frozen = [
          "amountExVat",
          "hours",
          "rate",
          "vatIncluded",
          "vatRate",
          "clientId",
          "invoiceId",
          "number",
        ] as const;
        const touched = frozen.some(
          (k) =>
            patchFields[k] !== undefined &&
            String(patchFields[k] ?? "") !== String((current as Record<string, unknown>)[k] ?? ""),
        );
        // The edit dialog re-sends line items on every save, so only a changed total counts.
        const totalChanged =
          !!lineItems &&
          lineItems.length > 0 &&
          Math.abs(sumLineItems(lineItems) - Number(current.amountExVat)) > 0.004;
        if (touched || totalChanged) {
          throw new Response(
            "Forbidden: approved credit notes can only be changed by an approver.",
            {
              status: 403,
            },
          );
        }
      }

      const amount = resolveAmount(
        lineItems,
        patchFields.hours,
        patchFields.rate,
        patchFields.amountExVat,
      );
      const set = {
        ...patchFields,
        ...(amount !== undefined ? { amountExVat: amount } : {}),
        ...("invoiceId" in patchFields ? { invoiceId: patchFields.invoiceId || null } : {}),
      };
      const [row] = await db
        .update(creditNotes)
        .set(set)
        .where(eq(creditNotes.id, data.id))
        .returning();
      if (row) {
        if (lineItems) await replaceLineItems(row.id, lineItems);
        await recordActivity({
          actor,
          action: "updated",
          module: "creditNotes",
          entityId: row.id,
          label: `Credit Note ${row.number}`,
          details: changedFieldsSummary(data.patch),
        });
      }
      return row && stripNulls({ ...row, ...(lineItems ? { lineItems } : {}) });
    }),
  );

export const deleteCreditNote = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const actor = await requirePermission("creditNotes", "delete");
    const [existing] = await db
      .select()
      .from(creditNotes)
      .where(eq(creditNotes.id, data.id))
      .limit(1);
    await db.update(creditNotes).set({ deletedAt: new Date() }).where(eq(creditNotes.id, data.id));
    await recordActivity({
      actor,
      action: "deleted",
      module: "creditNotes",
      entityId: data.id,
      label: existing ? `Credit Note ${existing.number}` : data.id,
    });
    return { ok: true };
  });
