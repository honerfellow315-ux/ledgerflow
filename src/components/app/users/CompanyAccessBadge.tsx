import { Building2, ShieldCheck } from "@/lib/icons";
import { cn } from "@/lib/utils";
import type { AccessSummary } from "@/lib/actions/companyAccess";

/**
 * Reads the two company-access modes off a user row. The columns are added by the
 * company-access migration; reading them through this helper keeps the Users screen
 * type-safe both before and after the schema change is merged.
 */
export function accessModesOf(user: object): {
  billingAccess: string | undefined;
  payrollAccess: string | undefined;
} {
  const u = user as { billingAccess?: unknown; payrollAccess?: unknown };
  return {
    billingAccess: typeof u.billingAccess === "string" ? u.billingAccess : undefined,
    payrollAccess: typeof u.payrollAccess === "string" ? u.payrollAccess : undefined,
  };
}

/** Small status pill for the Users table: what company data this user can reach. */
export function CompanyAccessBadge({
  role,
  billingAccess,
  payrollAccess,
}: {
  role: "admin" | "user";
  billingAccess?: string | undefined;
  payrollAccess?: string | undefined;
}) {
  if (role === "admin") {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-success/25 bg-success-soft px-2.5 py-0.5 text-[11px] font-semibold text-success">
        <ShieldCheck className="size-3" aria-hidden="true" />
        Admin · everything
      </span>
    );
  }

  const unrestricted = billingAccess === "all" && payrollAccess === "all";
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-semibold",
        unrestricted
          ? "border-border-strong bg-muted text-muted-foreground"
          : "border-warning/30 bg-warning-soft text-warning",
      )}
    >
      <Building2 className="size-3" aria-hidden="true" />
      {unrestricted ? "All companies" : "Restricted"}
    </span>
  );
}

function AccessLine({ label, summary }: { label: string; summary: AccessSummary | undefined }) {
  let body: React.ReactNode;
  if (!summary) {
    body = <span className="text-muted-foreground">…</span>;
  } else if (summary.mode === "all") {
    body = <span className="font-medium text-foreground">All companies ({summary.total})</span>;
  } else if (summary.names.length === 0) {
    body = <span className="font-semibold text-destructive">None (no access)</span>;
  } else {
    body = (
      <span className="font-medium text-foreground" title={summary.names.join(", ")}>
        {summary.names.join(", ")}
      </span>
    );
  }
  return (
    <div className="flex max-w-[28rem] items-baseline gap-1.5 whitespace-normal text-[12px] leading-snug">
      <span className="w-14 shrink-0 text-muted-foreground">{label}</span>
      {body}
    </div>
  );
}

/** The company names a user may reach, billing and payroll on separate lines. */
export function CompanyAccessNames({
  role,
  billing,
  payroll,
}: {
  role: "admin" | "user";
  billing: AccessSummary | undefined;
  payroll: AccessSummary | undefined;
}) {
  if (role === "admin") return <CompanyAccessBadge role="admin" />;
  return (
    <div className="space-y-1">
      <AccessLine label="Billing" summary={billing} />
      <AccessLine label="Payroll" summary={payroll} />
    </div>
  );
}
