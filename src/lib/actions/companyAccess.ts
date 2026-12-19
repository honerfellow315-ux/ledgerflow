import { createServerFn } from "@tanstack/react-start";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, withTransaction } from "../server/db";
import { companies, payrollCompanies, userCompanyAccess, users } from "../../../drizzle/schema";
import { requireAdmin } from "../server/auth";
import { recordActivity } from "../server/activity";

export interface AccessChoice {
  mode: "all" | "selected";
  ids: string[];
}
export interface UserCompanyAccess {
  userId: string;
  billing: AccessChoice;
  payroll: AccessChoice;
}
export interface AccessCompanyOption {
  id: string;
  name: string;
  active: boolean;
}

const choiceInput = z.object({
  mode: z.enum(["all", "selected"]),
  ids: z.array(z.string().min(1).max(200)).max(1000),
});

async function loadAccess(userId: string): Promise<UserCompanyAccess> {
  const [user] = await db
    .select({ billing: users.billingAccess, payroll: users.payrollAccess })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!user) throw new Response("User not found.", { status: 404 });
  const rows = await db
    .select({ kind: userCompanyAccess.kind, companyId: userCompanyAccess.companyId })
    .from(userCompanyAccess)
    .where(eq(userCompanyAccess.userId, userId));
  const idsFor = (kind: "billing" | "payroll") =>
    rows.filter((r) => r.kind === kind).map((r) => r.companyId);
  return {
    userId,
    billing: { mode: user.billing, ids: idsFor("billing") },
    payroll: { mode: user.payroll, ids: idsFor("payroll") },
  };
}

/** Removes duplicates, keeps order. */
const unique = (ids: string[]) => [...new Set(ids)];

/** Every id must exist (billing: not soft-deleted), otherwise 400. */
async function assertIdsExist(kind: "billing" | "payroll", ids: string[]) {
  if (ids.length === 0) return;
  const found =
    kind === "billing"
      ? await db
          .select({ id: companies.id })
          .from(companies)
          .where(and(inArray(companies.id, ids), isNull(companies.deletedAt)))
      : await db
          .select({ id: payrollCompanies.id })
          .from(payrollCompanies)
          .where(inArray(payrollCompanies.id, ids));
  const known = new Set(found.map((r) => r.id));
  if (ids.some((id) => !known.has(id))) {
    throw new Response(`Unknown ${kind} company selected.`, { status: 400 });
  }
}

export const getUserCompanyAccess = createServerFn({ method: "GET" })
  .validator(z.object({ userId: z.string() }))
  .handler(async ({ data }): Promise<UserCompanyAccess> => {
    await requireAdmin();
    return loadAccess(data.userId);
  });

export const setUserCompanyAccess = createServerFn({ method: "POST" })
  .validator(z.object({ userId: z.string(), billing: choiceInput, payroll: choiceInput }))
  .handler(async ({ data }): Promise<UserCompanyAccess> => {
    const admin = await requireAdmin();
    const [target] = await db
      .select({ id: users.id, username: users.username, displayName: users.displayName })
      .from(users)
      .where(eq(users.id, data.userId))
      .limit(1);
    if (!target) throw new Response("User not found.", { status: 404 });

    const billingIds = unique(data.billing.ids);
    const payrollIds = unique(data.payroll.ids);
    await assertIdsExist("billing", billingIds);
    await assertIdsExist("payroll", payrollIds);

    // Ids are only kept when the mode is "selected"; "all" needs no list.
    const keepBilling = data.billing.mode === "selected" ? billingIds : [];
    const keepPayroll = data.payroll.mode === "selected" ? payrollIds : [];

    await withTransaction(async () => {
      await db
        .update(users)
        .set({ billingAccess: data.billing.mode, payrollAccess: data.payroll.mode })
        .where(eq(users.id, data.userId));
      await db.delete(userCompanyAccess).where(eq(userCompanyAccess.userId, data.userId));
      const values = [
        ...keepBilling.map((companyId) => ({
          userId: data.userId,
          kind: "billing" as const,
          companyId,
        })),
        ...keepPayroll.map((companyId) => ({
          userId: data.userId,
          kind: "payroll" as const,
          companyId,
        })),
      ];
      if (values.length > 0) await db.insert(userCompanyAccess).values(values);
    });

    const describe = (label: string, mode: string, n: number) =>
      `${label}: ${mode === "all" ? "all" : `${n} selected`}`;
    await recordActivity({
      actor: admin,
      action: "updated",
      module: "users",
      entityId: target.id,
      label: `Changed company access for ${target.username}`,
      details: `${describe("Billing", data.billing.mode, keepBilling.length)}; ${describe(
        "Payroll",
        data.payroll.mode,
        keepPayroll.length,
      )}`,
    });
    return loadAccess(data.userId);
  });

export const listCompaniesForAccess = createServerFn({ method: "GET" }).handler(
  async (): Promise<{ billing: AccessCompanyOption[]; payroll: AccessCompanyOption[] }> => {
    await requireAdmin();
    const billing = await db
      .select({ id: companies.id, name: companies.name })
      .from(companies)
      .where(isNull(companies.deletedAt))
      .orderBy(asc(companies.name));
    const payroll = await db
      .select({
        id: payrollCompanies.id,
        name: payrollCompanies.name,
        active: payrollCompanies.active,
      })
      .from(payrollCompanies)
      .orderBy(asc(payrollCompanies.orderIndex), asc(payrollCompanies.name));
    return {
      // `companies` has no active flag: every non-deleted billing company counts as active.
      billing: billing.map((c) => ({ id: c.id, name: c.name, active: true })),
      payroll,
    };
  },
);

export interface AccessSummary {
  mode: "all" | "selected";
  /** Names of the companies the user may see (only when mode is "selected"). */
  names: string[];
  /** How many companies exist in total (for the "All (N)" text). */
  total: number;
}

/** For the Users table: per user, which billing and payroll companies they may reach, by name. */
export const listAllCompanyAccess = createServerFn({ method: "GET" }).handler(
  async (): Promise<Record<string, { billing: AccessSummary; payroll: AccessSummary }>> => {
    await requireAdmin();
    const [userRows, accessRows, billing, payroll] = await Promise.all([
      db
        .select({ id: users.id, billing: users.billingAccess, payroll: users.payrollAccess })
        .from(users),
      db
        .select({
          userId: userCompanyAccess.userId,
          kind: userCompanyAccess.kind,
          companyId: userCompanyAccess.companyId,
        })
        .from(userCompanyAccess),
      db
        .select({ id: companies.id, name: companies.name })
        .from(companies)
        .where(isNull(companies.deletedAt))
        .orderBy(asc(companies.name)),
      db
        .select({ id: payrollCompanies.id, name: payrollCompanies.name })
        .from(payrollCompanies)
        .orderBy(asc(payrollCompanies.orderIndex), asc(payrollCompanies.name)),
    ]);
    const billingNames = new Map(billing.map((c) => [c.id, c.name]));
    const payrollNames = new Map(payroll.map((c) => [c.id, c.name]));
    const out: Record<string, { billing: AccessSummary; payroll: AccessSummary }> = {};
    for (const u of userRows) {
      const namesFor = (kind: "billing" | "payroll", lookup: Map<string, string>) =>
        accessRows
          .filter((r) => r.userId === u.id && r.kind === kind)
          .map((r) => lookup.get(r.companyId))
          .filter((n): n is string => !!n)
          .sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
      out[u.id] = {
        billing: {
          mode: u.billing,
          names: u.billing === "selected" ? namesFor("billing", billingNames) : [],
          total: billing.length,
        },
        payroll: {
          mode: u.payroll,
          names: u.payroll === "selected" ? namesFor("payroll", payrollNames) : [],
          total: payroll.length,
        },
      };
    }
    return out;
  },
);
