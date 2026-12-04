import { createServerFn } from "@tanstack/react-start";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { money as zMoney, hoursAmount } from "../server/limits";
import { db } from "../server/db";
import { siteSheetRows } from "../../../drizzle/schema";
import { requirePermission } from "../server/auth";
import { uid } from "../server/id";
import { stripNulls, stripNullsAll } from "../server/normalize";
import { recordActivity, changedFieldsSummary } from "../server/activity";

// Hours / rate can be left blank (the sheet has rows with no hours), so they are nullable.
const nullableNumber = (schema: z.ZodNumber) => schema.nullable();

const rowFields = {
  siteName: z.string().max(300).default(""),
  hours: nullableNumber(hoursAmount).default(null),
  rate: nullableNumber(zMoney).default(null),
  amountExVat: zMoney.default(0),
  vatAmount: zMoney.default(0),
  amountIncVat: zMoney.default(0),
  invoiceNumber: z.string().max(100).default(""),
};
const rowInput = z.object(rowFields);

const MAX_IMPORT_ROWS = 500;

async function nextPosition(): Promise<number> {
  const [r] = await db
    .select({ max: sql<number>`coalesce(max(${siteSheetRows.position}), 0)` })
    .from(siteSheetRows);
  return Number(r?.max ?? 0) + 1;
}

const labelOf = (r: { siteName: string; invoiceNumber: string }) =>
  [r.siteName || "(no site)", r.invoiceNumber].filter(Boolean).join(" — ");

export const listSiteRows = createServerFn({ method: "GET" }).handler(async () => {
  await requirePermission("siteSheet", "view");
  return stripNullsAll(
    await db.select().from(siteSheetRows).orderBy(siteSheetRows.position, siteSheetRows.createdAt),
  );
});

export const addSiteRow = createServerFn({ method: "POST" })
  .validator(rowInput)
  .handler(async ({ data }) => {
    const actor = await requirePermission("siteSheet", "create");
    const [row] = await db
      .insert(siteSheetRows)
      .values({ id: uid("ss"), position: await nextPosition(), ...data })
      .returning();
    if (row) {
      await recordActivity({
        actor,
        action: "created",
        module: "siteSheet",
        entityId: row.id,
        label: labelOf(row),
      });
    }
    return row && stripNulls(row);
  });

export const updateSiteRow = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string(), patch: rowInput.partial() }))
  .handler(async ({ data }) => {
    const actor = await requirePermission("siteSheet", "edit");
    const [row] = await db
      .update(siteSheetRows)
      .set(data.patch)
      .where(eq(siteSheetRows.id, data.id))
      .returning();
    if (row) {
      await recordActivity({
        actor,
        action: "updated",
        module: "siteSheet",
        entityId: row.id,
        label: labelOf(row),
        details: changedFieldsSummary(data.patch),
      });
    }
    return row ? stripNulls(row) : null;
  });

export const deleteSiteRow = createServerFn({ method: "POST" })
  .validator(z.object({ id: z.string() }))
  .handler(async ({ data }) => {
    const actor = await requirePermission("siteSheet", "delete");
    const [existing] = await db
      .select()
      .from(siteSheetRows)
      .where(eq(siteSheetRows.id, data.id))
      .limit(1);
    await db.delete(siteSheetRows).where(eq(siteSheetRows.id, data.id));
    await recordActivity({
      actor,
      action: "deleted",
      module: "siteSheet",
      entityId: data.id,
      label: existing ? labelOf(existing) : data.id,
    });
    return { ok: true };
  });

/** Excel import: ADDS the rows below the existing ones (never replaces or removes anything). */
export const importSiteRows = createServerFn({ method: "POST" })
  .validator(z.object({ rows: z.array(rowInput).min(1).max(MAX_IMPORT_ROWS) }))
  .handler(async ({ data }) => {
    const actor = await requirePermission("siteSheet", "create");
    const start = await nextPosition();
    const inserted = await db
      .insert(siteSheetRows)
      .values(data.rows.map((r, i) => ({ id: uid("ss"), position: start + i, ...r })))
      .returning();
    await recordActivity({
      actor,
      action: "created",
      module: "siteSheet",
      label: `Excel import — ${inserted.length} rows`,
    });
    return stripNullsAll(inserted);
  });
