import { createServerFn } from "@tanstack/react-start";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { db } from "../server/db";
import { hoursNiMonths } from "../../../drizzle/schema";
import { requirePermission } from "../server/auth";
import { recordActivity } from "../server/activity";
import type { NiMonth } from "../niHours/calc";

const month = z.string().regex(/^\d{4}-\d{2}$/);
const hrs = z.number().min(0).max(1000);

export const getNiMonth = createServerFn({ method: "GET" })
  .validator(z.object({ month }))
  .handler(async ({ data }) => {
    await requirePermission("niHours", "view");
    const [row] = await db.select().from(hoursNiMonths).where(eq(hoursNiMonths.month, data.month));
    return (row?.data ?? null) as NiMonth | null;
  });

export const saveNiMonth = createServerFn({ method: "POST" })
  .validator(
    z.object({
      month,
      sheet: z.object({
        starts: z.array(z.number().int().min(1).max(31)).min(1).max(6),
        guards: z
          .array(
            z.object({
              key: z.string(),
              ni: z.string(),
              name: z.string(),
              days: z.record(z.string(), hrs),
              alloc: z.array(hrs).max(6),
              ref: hrs,
              note: z.string().max(300).optional(),
              mode: z.enum(["", "all", "none"]),
            }),
          )
          .max(3000),
      }),
    }),
  )
  .handler(async ({ data }) => {
    const actor = await requirePermission("niHours", "edit");
    await db
      .insert(hoursNiMonths)
      .values({ month: data.month, data: data.sheet })
      .onConflictDoUpdate({
        target: hoursNiMonths.month,
        set: { data: data.sheet, updatedAt: new Date() },
      });
    await recordActivity({
      actor,
      action: "updated",
      module: "niHours",
      entityId: data.month,
      label: `NI weekly hours — ${data.month}`,
    });
    return { ok: true };
  });

export const deleteNiMonth = createServerFn({ method: "POST" })
  .validator(z.object({ month }))
  .handler(async ({ data }) => {
    const actor = await requirePermission("niHours", "delete");
    await db.delete(hoursNiMonths).where(eq(hoursNiMonths.month, data.month));
    await recordActivity({
      actor,
      action: "deleted",
      module: "niHours",
      entityId: data.month,
      label: `NI weekly hours — ${data.month}`,
    });
    return { ok: true };
  });
