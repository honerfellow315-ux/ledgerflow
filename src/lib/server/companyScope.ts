/**
 * "Which companies may this user see" — the scope helpers every company-aware
 * query applies. Admins always see everything; other users are either on "all"
 * or "selected" (ids in user_company_access). "selected" with no ids sees nothing.
 * Never cached across requests: access changes apply immediately.
 */
import { and, eq, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { db } from "./db";
import { requireUser } from "./auth";
import { userCompanyAccess, users } from "../../../drizzle/schema";

export type CompanyScope = { all: true } | { all: false; ids: string[] };

type Kind = "billing" | "payroll";
type Who = { id: string; role: "admin" | "user" };
// Anything with drizzle's query builder (the app db, or a test database).
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- accepts neon-http and pglite handles
export type ScopeDb = any;

/** Shared implementation; `handle` is injectable so the DB check can use PGlite. */
export async function scopeForWith(handle: ScopeDb, user: Who, kind: Kind): Promise<CompanyScope> {
  if (user.role === "admin") return { all: true };
  const [row] = await handle
    .select({ billing: users.billingAccess, payroll: users.payrollAccess })
    .from(users)
    .where(eq(users.id, user.id))
    .limit(1);
  // Unknown user row: fail closed.
  if (!row) return { all: false, ids: [] };
  const mode = kind === "billing" ? row.billing : row.payroll;
  if (mode === "all") return { all: true };
  const rows: { companyId: string }[] = await handle
    .select({ companyId: userCompanyAccess.companyId })
    .from(userCompanyAccess)
    .where(and(eq(userCompanyAccess.userId, user.id), eq(userCompanyAccess.kind, kind)));
  return { all: false, ids: rows.map((r) => r.companyId) };
}

/** Scope of a given user row (admin => all). */
export async function billingScopeFor(user: {
  id: string;
  role: "admin" | "user";
}): Promise<CompanyScope> {
  return scopeForWith(db, user, "billing");
}
export async function payrollScopeFor(user: {
  id: string;
  role: "admin" | "user";
}): Promise<CompanyScope> {
  return scopeForWith(db, user, "payroll");
}

/** Scope of the CURRENT logged-in user (calls requireUser(); throws 401 if none). */
export async function getBillingScope(): Promise<CompanyScope> {
  return billingScopeFor(await requireUser());
}
export async function getPayrollScope(): Promise<CompanyScope> {
  return payrollScopeFor(await requireUser());
}

/** true when the scope covers this company id. null/undefined company => only when scope.all. */
export function scopeAllows(scope: CompanyScope, companyId: string | null | undefined): boolean {
  if (scope.all) return true;
  if (companyId === null || companyId === undefined) return false;
  return scope.ids.includes(companyId);
}

/** Throws `new Response("Forbidden", { status: 403 })` when not allowed. */
export function assertScopeAllows(scope: CompanyScope, companyId: string | null | undefined): void {
  if (!scopeAllows(scope, companyId)) throw new Response("Forbidden", { status: 403 });
}

/** SQL condition for use in .where(): undefined when scope.all (no filter);
 *  `false` condition when ids is empty; otherwise `column IN (...)`.
 *  Rows whose column is NULL never match unless scope.all. */
export function scopeSql(scope: CompanyScope, column: AnyColumn | SQL): SQL | undefined {
  if (scope.all) return undefined;
  if (scope.ids.length === 0) return sql`false`;
  // NULL IN (...) is never true, so NULL company rows are excluded.
  return inArray(column as AnyColumn, scope.ids);
}
