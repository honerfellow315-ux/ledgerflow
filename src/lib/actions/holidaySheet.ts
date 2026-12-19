import { createServerFn } from "@tanstack/react-start";
import { and, between, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../server/db";
import {
  holidayBalances,
  payrollCompanyStaff,
  payrollLines,
  payrollSheets,
  payrollStaff,
} from "../../../drizzle/schema";
import { requirePermission } from "../server/auth";
import { getPayrollScope, scopeSql } from "../server/companyScope";
import { recordActivity } from "../server/activity";
import { financialYearMonths, type HolidayRow, type HolidaySheetData } from "../holiday/sheet";

const monthText = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);

/** Overall status of a guard across every payroll company they are linked to. */
function overallStatus(
  staff: { contractStatus: string | null; active: boolean },
  links: { contractStatus: string | null }[],
): string {
  const effective = (links.length > 0 ? links : [{ contractStatus: null }]).map(
    (l) => l.contractStatus || staff.contractStatus || "Active",
  );
  let status = effective.includes("Active")
    ? "Active"
    : effective.includes("Need P45")
      ? "Need P45"
      : "P45";
  if (!staff.active && status !== "P45") status = "Terminated";
  return status;
}

/**
 * The whole Holiday Sheet for one financial year. Paid holiday hours and the uniform paid month
 * are read live from the payroll sheets (only the payroll companies this user may see);
 * the balances are the hand-entered ones. Nothing is written here.
 */
export const getHolidaySheet = createServerFn({ method: "POST" })
  .validator(z.object({ year: z.number().int().min(2000).max(2100) }))
  .handler(async ({ data }): Promise<HolidaySheetData> => {
    await requirePermission("payroll", "view");
    const scope = await getPayrollScope();
    const months = financialYearMonths(data.year);

    const perMonth = await db
      .select({
        staffId: payrollLines.staffId,
        month: payrollSheets.month,
        paid: sql<number>`coalesce(sum(case when ${payrollLines.holidayRate} is not null then ${payrollLines.holidayEntitlement} else 0 end), 0)::float`,
        uniform: sql<number>`coalesce(sum(${payrollLines.uniformCost}), 0)::float`,
        rate: sql<number>`coalesce(max(case when ${payrollLines.rate} > 0 then ${payrollLines.rate} end), 0)::float`,
      })
      .from(payrollLines)
      .innerJoin(payrollSheets, eq(payrollLines.sheetId, payrollSheets.id))
      .where(scopeSql(scope, payrollSheets.companyId))
      .groupBy(payrollLines.staffId, payrollSheets.month);

    const staffIds = [...new Set(perMonth.map((r) => r.staffId))];
    if (staffIds.length === 0) return { year: data.year, months, rows: [] };

    const [staffRows, linkRows, balanceRows] = await Promise.all([
      db
        .select({
          id: payrollStaff.id,
          name: payrollStaff.name,
          ni: payrollStaff.ni,
          active: payrollStaff.active,
          contractStatus: payrollStaff.contractStatus,
          start: payrollStaff.employmentStartDate,
        })
        .from(payrollStaff)
        .where(inArray(payrollStaff.id, staffIds)),
      db
        .select({
          staffId: payrollCompanyStaff.staffId,
          contractStatus: payrollCompanyStaff.contractStatus,
        })
        .from(payrollCompanyStaff)
        .where(
          and(
            inArray(payrollCompanyStaff.staffId, staffIds),
            eq(payrollCompanyStaff.active, true),
            scopeSql(scope, payrollCompanyStaff.companyId),
          ),
        ),
      db
        .select({
          staffId: holidayBalances.staffId,
          month: holidayBalances.month,
          hours: holidayBalances.hours,
        })
        .from(holidayBalances)
        .where(
          and(
            inArray(holidayBalances.staffId, staffIds),
            between(holidayBalances.month, months[0]!, months[11]!),
          ),
        ),
    ]);

    const linksOf = new Map<string, { contractStatus: string | null }[]>();
    for (const l of linkRows) {
      const list = linksOf.get(l.staffId) ?? [];
      list.push({ contractStatus: l.contractStatus });
      linksOf.set(l.staffId, list);
    }

    const rows: HolidayRow[] = staffRows.map((s) => {
      const mine = perMonth.filter((r) => r.staffId === s.id);
      const paid: Record<string, number> = {};
      let uniformMonth = "";
      let rate = 0;
      let rateMonth = "";
      for (const r of mine) {
        if (months.includes(r.month) && r.paid > 0) paid[r.month] = Number(r.paid);
        if (r.uniform > 0 && r.month > uniformMonth) uniformMonth = r.month;
        if (r.rate > 0 && r.month > rateMonth) {
          rateMonth = r.month;
          rate = Number(r.rate);
        }
      }
      const balances: Record<string, number> = {};
      for (const b of balanceRows) if (b.staffId === s.id) balances[b.month] = Number(b.hours);
      return {
        staffId: s.id,
        name: s.name,
        ni: s.ni,
        status: overallStatus(s, linksOf.get(s.id) ?? []),
        joinDate: s.start ?? "",
        uniformMonth,
        rate,
        paid,
        balances,
      };
    });
    rows.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
    return { year: data.year, months, rows };
  });

/** Saves (or clears, with hours = null) one hand-entered balance cell. */
export const setHolidayBalance = createServerFn({ method: "POST" })
  .validator(
    z.object({
      staffId: z.string().min(1),
      month: monthText,
      hours: z.number().finite().min(-100000).max(100000).nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const actor = await requirePermission("payroll", "edit");
    const [staff] = await db
      .select({ id: payrollStaff.id, name: payrollStaff.name })
      .from(payrollStaff)
      .where(eq(payrollStaff.id, data.staffId))
      .limit(1);
    if (!staff) throw new Response("Staff member not found", { status: 404 });

    if (data.hours === null) {
      await db
        .delete(holidayBalances)
        .where(
          and(eq(holidayBalances.staffId, data.staffId), eq(holidayBalances.month, data.month)),
        );
    } else {
      const hours = Math.round(data.hours * 100) / 100;
      await db
        .insert(holidayBalances)
        .values({ staffId: data.staffId, month: data.month, hours })
        .onConflictDoUpdate({
          target: [holidayBalances.staffId, holidayBalances.month],
          set: { hours, updatedAt: sql`now()` },
        });
    }
    await recordActivity({
      actor,
      action: "updated",
      module: "payroll",
      entityId: data.staffId,
      label: `Holiday balance — ${staff.name} (${data.month})`,
      details: data.hours === null ? "cleared" : `${data.hours} hours`,
    });
    return { ok: true as const };
  });
