import { createServerFn } from "@tanstack/react-start";
import { and, between, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "../server/db";
import {
  holidayBalances,
  holidayPaidEntries,
  holidayRates,
  holidaySettled,
  payrollCompanies,
  payrollCompanyStaff,
  payrollLines,
  payrollSheets,
  payrollStaff,
} from "../../../drizzle/schema";
import { requirePermission } from "../server/auth";
import { assertScopeAllows, getPayrollScope, scopeSql } from "../server/companyScope";
import { recordActivity } from "../server/activity";
import {
  financialYearMonths,
  round2,
  type HolidayRow,
  type HolidaySheetData,
} from "../holiday/sheet";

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
 * The whole Holiday Sheet for one financial year, optionally for one payroll company.
 * Paid holiday hours and the uniform paid month are read live from the payroll sheets
 * (only the companies this user may see); a hand-typed paid entry replaces the payroll
 * figure for that guard, company and month. Nothing is written here.
 */
export const getHolidaySheet = createServerFn({ method: "POST" })
  .validator(
    z.object({ year: z.number().int().min(2000).max(2100), companyId: z.string().optional() }),
  )
  .handler(async ({ data }): Promise<HolidaySheetData> => {
    await requirePermission("payroll", "view");
    const scope = await getPayrollScope();
    if (data.companyId) assertScopeAllows(scope, data.companyId);
    const only = data.companyId;
    const months = financialYearMonths(data.year);

    const companies = await db
      .select({
        id: payrollCompanies.id,
        name: payrollCompanies.name,
        defaultRate: payrollCompanies.defaultRate,
      })
      .from(payrollCompanies)
      .where(scopeSql(scope, payrollCompanies.id))
      .orderBy(payrollCompanies.orderIndex, payrollCompanies.name);

    const [perMonth, linkRows, entryRows] = await Promise.all([
      db
        .select({
          staffId: payrollLines.staffId,
          companyId: payrollSheets.companyId,
          month: payrollSheets.month,
          paid: sql<number>`coalesce(sum(case when ${payrollLines.holidayRate} is not null then ${payrollLines.holidayEntitlement} else 0 end), 0)::float`,
          uniform: sql<number>`coalesce(sum(${payrollLines.uniformCost}), 0)::float`,
          rate: sql<number>`coalesce(max(case when ${payrollLines.rate} > 0 then ${payrollLines.rate} end), 0)::float`,
        })
        .from(payrollLines)
        .innerJoin(payrollSheets, eq(payrollLines.sheetId, payrollSheets.id))
        .where(
          and(
            scopeSql(scope, payrollSheets.companyId),
            only ? eq(payrollSheets.companyId, only) : undefined,
          ),
        )
        .groupBy(payrollLines.staffId, payrollSheets.companyId, payrollSheets.month),
      db
        .select({
          staffId: payrollCompanyStaff.staffId,
          companyId: payrollCompanyStaff.companyId,
          contractStatus: payrollCompanyStaff.contractStatus,
          rate: payrollCompanyStaff.rate,
          active: payrollCompanyStaff.active,
          start: payrollCompanyStaff.startDate,
        })
        .from(payrollCompanyStaff)
        .where(
          and(
            scopeSql(scope, payrollCompanyStaff.companyId),
            only ? eq(payrollCompanyStaff.companyId, only) : undefined,
          ),
        ),
      db
        .select({
          staffId: holidayPaidEntries.staffId,
          companyId: holidayPaidEntries.companyId,
          month: holidayPaidEntries.month,
          hours: holidayPaidEntries.hours,
        })
        .from(holidayPaidEntries)
        .where(
          and(
            between(holidayPaidEntries.month, months[0]!, months[11]!),
            scopeSql(scope, holidayPaidEntries.companyId),
            only ? eq(holidayPaidEntries.companyId, only) : undefined,
          ),
        ),
    ]);

    // Ended links are only read for their start date.
    const activeLinks = linkRows.filter((l) => l.active);
    const staffIds = [
      ...new Set([...perMonth, ...activeLinks, ...entryRows].map((r) => r.staffId)),
    ];
    const companyList = companies.map((c) => ({ id: c.id, name: c.name }));
    if (staffIds.length === 0) return { year: data.year, months, companies: companyList, rows: [] };

    const [staffRows, balanceRows, rateRows, settledRows] = await Promise.all([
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
      db
        .select({ staffId: holidayRates.staffId, rate: holidayRates.rate })
        .from(holidayRates)
        .where(inArray(holidayRates.staffId, staffIds))
        // The sheet must still open if the holiday_rates SQL has not been run yet.
        .catch((err: unknown) => {
          console.error("holiday_rates could not be read", err);
          return [];
        }),
      db
        .select({ staffId: holidaySettled.staffId })
        .from(holidaySettled)
        .where(and(inArray(holidaySettled.staffId, staffIds), eq(holidaySettled.year, data.year)))
        // The sheet must still open if the holiday_settled SQL has not been run yet.
        .catch((err: unknown) => {
          console.error("holiday_settled could not be read", err);
          return [];
        }),
    ]);
    const typedRates = new Map(rateRows.map((r) => [r.staffId, Number(r.rate)]));

    const settled = new Set(settledRows.map((r) => r.staffId));

    const byStaff = <T extends { staffId: string }>(list: T[]) => {
      const map = new Map<string, T[]>();
      for (const item of list) {
        const own = map.get(item.staffId);
        if (own) own.push(item);
        else map.set(item.staffId, [item]);
      }
      return map;
    };
    const payrollOf = byStaff(perMonth);
    const linksOf = byStaff(activeLinks);
    const allLinksOf = byStaff(linkRows);
    const entriesOf = byStaff(entryRows);
    const balancesOf = byStaff(balanceRows);

    const rows: HolidayRow[] = staffRows.map((s) => {
      const mine = payrollOf.get(s.id) ?? [];
      const links = linksOf.get(s.id) ?? [];
      const entries = entriesOf.get(s.id) ?? [];
      const companyIds = new Set([...mine, ...links, ...entries].map((r) => r.companyId));
      const own = companies.filter((c) => companyIds.has(c.id));

      // One figure per month + company: payroll first, a typed entry replaces it.
      const cells = new Map<string, number>();
      let uniformMonth = "";
      let rate = 0;
      let rateMonth = "";
      for (const r of mine) {
        if (months.includes(r.month)) cells.set(`${r.month}|${r.companyId}`, Number(r.paid));
        if (r.uniform > 0 && r.month > uniformMonth) uniformMonth = r.month;
        if (r.rate > 0 && r.month > rateMonth) {
          rateMonth = r.month;
          rate = Number(r.rate);
        }
      }
      // No payroll line yet: use the guard's (or the company's) rate.
      if (!rate) rate = Number(links[0]?.rate ?? own[0]?.defaultRate ?? 0);
      const typedRate = typedRates.get(s.id);
      // Same rule as the Payroll page: the company's own start date wins over the shared one.
      const linkStarts = (allLinksOf.get(s.id) ?? []).flatMap((l) => (l.start ? [l.start] : []));
      const joinDate = linkStarts.sort()[0] ?? s.start ?? "";
      const manualPaid: Record<string, boolean> = {};
      for (const e of entries) {
        cells.set(`${e.month}|${e.companyId}`, Number(e.hours));
        manualPaid[e.month] = true;
      }
      const paid: Record<string, number> = {};
      for (const [key, value] of cells) {
        const month = key.slice(0, 7);
        paid[month] = round2((paid[month] ?? 0) + value);
      }
      for (const month of Object.keys(paid))
        if (!paid[month] && !manualPaid[month]) delete paid[month];

      const balances: Record<string, number> = {};
      for (const b of balancesOf.get(s.id) ?? []) balances[b.month] = Number(b.hours);
      return {
        staffId: s.id,
        name: s.name,
        ni: s.ni,
        status: overallStatus(s, links),
        joinDate,
        uniformMonth,
        rate: typedRate ?? rate,
        manualRate: typedRate !== undefined,
        companies: own.map((c) => c.name),
        entryCompanyId: only ?? (own.length === 1 ? own[0]!.id : ""),
        paid,
        manualPaid,
        balances,
        settled: settled.has(s.id),
      };
    });
    rows.sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
    return { year: data.year, months, companies: companyList, rows };
  });

/** Saves one hand-typed paid cell; hours = null goes back to the payroll figure. */
export const setHolidayPaid = createServerFn({ method: "POST" })
  .validator(
    z.object({
      staffId: z.string().min(1),
      companyId: z.string().min(1),
      month: monthText,
      hours: z.number().finite().min(-100000).max(100000).nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const actor = await requirePermission("payroll", "edit");
    assertScopeAllows(await getPayrollScope(), data.companyId);
    const [staff] = await db
      .select({ name: payrollStaff.name })
      .from(payrollStaff)
      .where(eq(payrollStaff.id, data.staffId))
      .limit(1);
    if (!staff) throw new Response("Staff member not found", { status: 404 });

    if (data.hours === null) {
      await db
        .delete(holidayPaidEntries)
        .where(
          and(
            eq(holidayPaidEntries.staffId, data.staffId),
            eq(holidayPaidEntries.companyId, data.companyId),
            eq(holidayPaidEntries.month, data.month),
          ),
        );
    } else {
      const hours = round2(data.hours);
      await db
        .insert(holidayPaidEntries)
        .values({ staffId: data.staffId, companyId: data.companyId, month: data.month, hours })
        .onConflictDoUpdate({
          target: [
            holidayPaidEntries.staffId,
            holidayPaidEntries.companyId,
            holidayPaidEntries.month,
          ],
          set: { hours, updatedAt: sql`now()` },
        });
    }
    await recordActivity({
      actor,
      action: "updated",
      module: "payroll",
      entityId: data.staffId,
      label: `Holiday paid — ${staff.name} (${data.month})`,
      details: data.hours === null ? "back to payroll figure" : `${data.hours} hours`,
    });
    return { ok: true as const };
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

/** Saves the hourly rate typed on the Holiday Sheet; rate = null goes back to the payroll rate. */
export const setHolidayRate = createServerFn({ method: "POST" })
  .validator(
    z.object({
      staffId: z.string().min(1),
      rate: z.number().finite().min(0).max(10000).nullable(),
    }),
  )
  .handler(async ({ data }) => {
    const actor = await requirePermission("payroll", "edit");
    const [staff] = await db
      .select({ name: payrollStaff.name })
      .from(payrollStaff)
      .where(eq(payrollStaff.id, data.staffId))
      .limit(1);
    if (!staff) throw new Response("Staff member not found", { status: 404 });

    if (data.rate === null) {
      await db.delete(holidayRates).where(eq(holidayRates.staffId, data.staffId));
    } else {
      const rate = round2(data.rate);
      await db
        .insert(holidayRates)
        .values({ staffId: data.staffId, rate })
        .onConflictDoUpdate({
          target: holidayRates.staffId,
          set: { rate, updatedAt: sql`now()` },
        });
    }
    await recordActivity({
      actor,
      action: "updated",
      module: "payroll",
      entityId: data.staffId,
      label: `Holiday rate — ${staff.name}`,
      details: data.rate === null ? "back to payroll rate" : `£${data.rate}`,
    });
    return { ok: true as const };
  });

/** Marks (or unmarks) a guard's holiday for one financial year as fully paid. */
export const setHolidaySettled = createServerFn({ method: "POST" })
  .validator(
    z.object({
      staffId: z.string().min(1),
      year: z.number().int().min(2000).max(2100),
      settled: z.boolean(),
    }),
  )
  .handler(async ({ data }) => {
    const actor = await requirePermission("payroll", "edit");
    const [staff] = await db
      .select({ name: payrollStaff.name })
      .from(payrollStaff)
      .where(eq(payrollStaff.id, data.staffId))
      .limit(1);
    if (!staff) throw new Response("Staff member not found", { status: 404 });

    if (data.settled) {
      await db
        .insert(holidaySettled)
        .values({ staffId: data.staffId, year: data.year })
        .onConflictDoNothing();
    } else {
      await db
        .delete(holidaySettled)
        .where(and(eq(holidaySettled.staffId, data.staffId), eq(holidaySettled.year, data.year)));
    }
    await recordActivity({
      actor,
      action: "updated",
      module: "payroll",
      entityId: data.staffId,
      label: `Holiday status — ${staff.name} (${data.year})`,
      details: data.settled ? "marked paid" : "mark removed",
    });
    return { ok: true as const };
  });
