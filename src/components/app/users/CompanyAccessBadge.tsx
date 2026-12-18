import { Building2, ShieldCheck } from "@/lib/icons";
import { cn } from "@/lib/utils";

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
