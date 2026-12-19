import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { hasPermission } from "../permissions";
import { requirePermission, requireUser } from "../server/auth";
import { assertScopeAllows, getBillingScope, getPayrollScope } from "../server/companyScope";
import {
  loadBillingOptions,
  loadBillingStats,
  loadPaymentProjection,
  loadSalaryProjection,
  loadPayrollOptions,
  loadPayrollStats,
} from "../server/companyStats";
import {
  DEFAULT_STATS_MONTHS,
  MAX_STATS_MONTHS,
  type CompanyStatsResult,
  type PaymentProjectionResult,
  type SalaryProjectionResult,
  type StatsOptions,
} from "../companyStats/data";

/**
 * Company Stats pickers: only the companies and clients inside this user's access, plus whether
 * the user may open the billing / payroll tabs. Nothing is written.
 */
export const getStatsOptions = createServerFn({ method: "GET" }).handler(
  async (): Promise<StatsOptions> => {
    const user = await requireUser();
    const can = (module: "reports" | "invoices" | "payroll") =>
      hasPermission(user.role, user.permissions, module, "view");
    const canSeeBilling = can("reports") && can("invoices");
    const canSeePayroll = can("reports") && can("payroll");
    const [billing, payroll] = await Promise.all([
      canSeeBilling
        ? getBillingScope().then(loadBillingOptions)
        : Promise.resolve({ billing: [], clients: [] }),
      canSeePayroll ? getPayrollScope().then(loadPayrollOptions) : Promise.resolve([]),
    ]);
    return {
      billing: billing.billing,
      payroll,
      clients: billing.clients,
      canSeeBilling,
      canSeePayroll,
    };
  },
);

/**
 * Month-by-month and all-time numbers for one billing view (optionally one company / one client)
 * or for the payroll companies. `companyId = null` means "every company this user may see".
 */
export const getCompanyStats = createServerFn({ method: "GET" })
  .validator(
    z.object({
      kind: z.enum(["billing", "payroll"]),
      companyId: z.string().min(1).nullable().default(null),
      clientId: z.string().min(1).nullable().default(null),
      months: z.number().int().min(1).max(MAX_STATS_MONTHS).default(DEFAULT_STATS_MONTHS),
    }),
  )
  .handler(async ({ data }): Promise<CompanyStatsResult> => {
    if (data.kind === "billing") {
      await requirePermission("reports", "view");
      await requirePermission("invoices", "view");
      const scope = await getBillingScope();
      if (data.companyId) assertScopeAllows(scope, data.companyId);
      return loadBillingStats({
        scope,
        companyId: data.companyId,
        clientId: data.clientId,
        months: data.months,
      });
    }
    await requirePermission("reports", "view");
    await requirePermission("payroll", "view");
    const scope = await getPayrollScope();
    if (data.companyId) assertScopeAllows(scope, data.companyId);
    return loadPayrollStats({ scope, companyId: data.companyId, months: data.months });
  });

/**
 * Payment Projection (billing only): money received per month, what is still expected in the
 * coming months (by invoice due date) and the overdue invoices. Nothing is written.
 */
export const getPaymentProjection = createServerFn({ method: "GET" })
  .validator(
    z.object({
      companyId: z.string().min(1).nullable().default(null),
      clientId: z.string().min(1).nullable().default(null),
      months: z.number().int().min(1).max(MAX_STATS_MONTHS).default(DEFAULT_STATS_MONTHS),
    }),
  )
  .handler(async ({ data }): Promise<PaymentProjectionResult> => {
    await requirePermission("reports", "view");
    await requirePermission("invoices", "view");
    const scope = await getBillingScope();
    if (data.companyId) assertScopeAllows(scope, data.companyId);
    return loadPaymentProjection({
      scope,
      companyId: data.companyId,
      clientId: data.clientId,
      months: data.months,
    });
  });

/**
 * Salary cover for the Payment Projection: the salary sheet totals per month (total, payroll,
 * cash paid, still to pay). Needs the Salary permission and is business-wide, so the screen only
 * asks for it when no company / client filter is chosen. Nothing is written.
 */
export const getSalaryProjection = createServerFn({ method: "GET" })
  .validator(
    z.object({
      months: z.number().int().min(1).max(MAX_STATS_MONTHS).default(DEFAULT_STATS_MONTHS),
    }),
  )
  .handler(async ({ data }): Promise<SalaryProjectionResult> => {
    await requirePermission("reports", "view");
    await requirePermission("salary", "view");
    return loadSalaryProjection(data.months);
  });
