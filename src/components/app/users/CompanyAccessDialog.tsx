import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Building2, Search } from "@/lib/icons";
import { cn } from "@/lib/utils";
import {
  getUserCompanyAccess,
  listCompaniesForAccess,
  setUserCompanyAccess,
  type AccessChoice,
  type AccessCompanyOption,
} from "@/lib/actions/companyAccess";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface CompanyAccessUser {
  id: string;
  username: string;
  displayName?: string | null;
  role: "admin" | "user";
}

type Kind = "billing" | "payroll";

const KIND_TEXT: Record<Kind, { noun: string; helper: string }> = {
  billing: {
    noun: "billing",
    helper: "Controls invoices, payments, statements, credit notes, clients and reports.",
  },
  payroll: {
    noun: "payroll",
    helper: "Controls payroll sheets, payslips, staff and timesheets.",
  },
};

/** The wire format keeps no ids when everyone is allowed, so dirty checks compare like with like. */
function normalise(choice: AccessChoice, valid: Set<string>): AccessChoice {
  if (choice.mode === "all") return { mode: "all", ids: [] };
  return { mode: "selected", ids: [...new Set(choice.ids)].filter((id) => valid.has(id)).sort() };
}

const sameChoice = (a: AccessChoice, b: AccessChoice) =>
  a.mode === b.mode && a.ids.length === b.ids.length && a.ids.every((id, i) => id === b.ids[i]);

function Segmented({
  value,
  onChange,
  disabled,
  label,
}: {
  value: AccessChoice["mode"];
  onChange: (v: AccessChoice["mode"]) => void;
  disabled?: boolean;
  label: string;
}) {
  const options: { value: AccessChoice["mode"]; text: string }[] = [
    { value: "all", text: "All companies" },
    { value: "selected", text: "Selected only" },
  ];

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) {
      e.preventDefault();
      const next = value === "all" ? "selected" : "all";
      onChange(next);
      const group = e.currentTarget.parentElement;
      window.requestAnimationFrame(() =>
        group?.querySelector<HTMLButtonElement>(`[data-value="${next}"]`)?.focus(),
      );
    }
  };

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5"
    >
      {options.map((o) => {
        const active = value === o.value;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            aria-checked={active}
            data-value={o.value}
            tabIndex={active ? 0 : -1}
            disabled={disabled}
            onClick={() => onChange(o.value)}
            onKeyDown={onKeyDown}
            className={cn(
              "cursor-pointer rounded-md px-3.5 py-1.5 text-[13px] font-medium transition-colors focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50",
              active
                ? "bg-card text-foreground shadow-sm ring-1 ring-border-strong"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {o.text}
          </button>
        );
      })}
    </div>
  );
}

function AccessPanel({
  kind,
  companies,
  choice,
  onChange,
  disabled,
}: {
  kind: Kind;
  companies: AccessCompanyOption[];
  choice: AccessChoice;
  onChange: (next: AccessChoice) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState("");
  const text = KIND_TEXT[kind];
  const selected = useMemo(() => new Set(choice.ids), [choice.ids]);
  const validSelectedCount = companies.filter((c) => selected.has(c.id)).length;
  const showSearch = companies.length > 6;
  const allMode = choice.mode === "all";
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? companies.filter((c) => c.name.toLowerCase().includes(q)) : companies;
  }, [companies, query]);

  const toggle = (id: string, on: boolean) => {
    const next = new Set(choice.ids);
    if (on) next.add(id);
    else next.delete(id);
    onChange({ mode: "selected", ids: [...next] });
  };

  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Segmented
          label={`${text.noun} company access`}
          value={choice.mode}
          disabled={disabled}
          onChange={(mode) => onChange({ ...choice, mode })}
        />
        <p className="text-xs text-muted-foreground">{text.helper}</p>
      </div>

      {companies.length === 0 ? (
        <p className="rounded-lg border border-dashed border-border-strong px-4 py-6 text-center text-[13px] text-muted-foreground">
          There are no {text.noun} companies yet. Add one first, then come back here.
        </p>
      ) : (
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-muted-foreground" aria-live="polite">
              {allMode
                ? `All ${companies.length} companies are allowed`
                : `${validSelectedCount} of ${companies.length} selected`}
            </span>
            <span
              className={cn("flex items-center gap-1 text-muted-foreground", allMode && "hidden")}
            >
              <button
                type="button"
                disabled={disabled}
                onClick={() =>
                  onChange({
                    mode: "selected",
                    ids: [...new Set([...choice.ids, ...visible.map((c) => c.id)])],
                  })
                }
                className="cursor-pointer rounded px-1.5 py-0.5 font-medium text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Select all
              </button>
              <span aria-hidden="true">·</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  const hide = new Set(visible.map((c) => c.id));
                  onChange({ mode: "selected", ids: choice.ids.filter((id) => !hide.has(id)) });
                }}
                className="cursor-pointer rounded px-1.5 py-0.5 font-medium text-primary hover:underline focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring/30 disabled:cursor-not-allowed disabled:opacity-50"
              >
                Clear
              </button>
            </span>
          </div>

          {showSearch ? (
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search companies"
                aria-label={`Search ${text.noun} companies`}
                className="pl-9"
              />
            </div>
          ) : null}

          <ul className="max-h-64 divide-y divide-border overflow-y-auto rounded-lg border border-border">
            {visible.length === 0 ? (
              <li className="px-3.5 py-5 text-center text-[13px] text-muted-foreground">
                No company matches “{query.trim()}”.
              </li>
            ) : (
              visible.map((c) => (
                <li key={c.id}>
                  <label
                    className={cn(
                      "flex cursor-pointer items-center gap-3 rounded-md px-3.5 py-2.5 text-[13px] transition-colors hover:bg-accent/60",
                      (disabled || allMode) && "cursor-not-allowed opacity-60 hover:bg-transparent",
                    )}
                  >
                    <Checkbox
                      checked={allMode || selected.has(c.id)}
                      disabled={disabled || allMode}
                      onCheckedChange={(v) => toggle(c.id, v === true)}
                    />
                    <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
                    {!c.active ? (
                      <span className="shrink-0 text-xs text-muted-foreground">Inactive</span>
                    ) : null}
                  </label>
                </li>
              ))
            )}
          </ul>

          {!allMode && validSelectedCount === 0 ? (
            <p
              role="status"
              className="rounded-lg border border-warning/30 bg-warning-soft px-3.5 py-2.5 text-xs text-warning"
            >
              This user will not see any {text.noun} data.
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function LoadingRows() {
  return (
    <div role="status" aria-label="Loading" className="space-y-3 py-2">
      <Skeleton className="h-9 w-56" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
      <Skeleton className="h-9 w-full" />
      <span className="sr-only">Loading…</span>
    </div>
  );
}

export function CompanyAccessDialog({
  user,
  open,
  onOpenChange,
}: {
  user: CompanyAccessUser | null;
  open: boolean;
  onOpenChange: (v: boolean) => void;
}) {
  const qc = useQueryClient();
  const userId = user?.id ?? "";
  const enabled = open && !!user;

  const accessQ = useQuery({
    queryKey: ["company-access", userId],
    queryFn: () => unwrap(getUserCompanyAccess({ data: { userId } })),
    enabled,
    staleTime: 0,
    gcTime: 0,
  });
  const optionsQ = useQuery({
    queryKey: ["company-access-options"],
    queryFn: () => unwrap(listCompaniesForAccess()),
    enabled,
    staleTime: 0,
  });

  const billingCompanies = useMemo(() => optionsQ.data?.billing ?? [], [optionsQ.data]);
  const payrollCompanies = useMemo(() => optionsQ.data?.payroll ?? [], [optionsQ.data]);
  const validBilling = useMemo(
    () => new Set(billingCompanies.map((c) => c.id)),
    [billingCompanies],
  );
  const validPayroll = useMemo(
    () => new Set(payrollCompanies.map((c) => c.id)),
    [payrollCompanies],
  );

  const [billing, setBilling] = useState<AccessChoice>({ mode: "all", ids: [] });
  const [payroll, setPayroll] = useState<AccessChoice>({ mode: "all", ids: [] });
  const [tab, setTab] = useState<Kind>("billing");

  // Load the saved choice into the draft once per opening.
  const loaded = accessQ.data;
  useEffect(() => {
    if (!open) return;
    setTab("billing");
  }, [open, userId]);
  useEffect(() => {
    if (!loaded) return;
    setBilling({ mode: loaded.billing.mode, ids: loaded.billing.ids });
    setPayroll({ mode: loaded.payroll.mode, ids: loaded.payroll.ids });
  }, [loaded]);

  const ready = !!loaded && !!optionsQ.data;
  const isAdmin = user?.role === "admin";

  const dirty = useMemo(() => {
    if (!loaded || !optionsQ.data) return false;
    return (
      !sameChoice(normalise(billing, validBilling), normalise(loaded.billing, validBilling)) ||
      !sameChoice(normalise(payroll, validPayroll), normalise(loaded.payroll, validPayroll))
    );
  }, [loaded, optionsQ.data, billing, payroll, validBilling, validPayroll]);

  const save = useMutation({
    mutationFn: () =>
      unwrap(
        setUserCompanyAccess({
          data: {
            userId,
            billing: normalise(billing, validBilling),
            payroll: normalise(payroll, validPayroll),
          },
        }),
      ),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["users"] });
      qc.invalidateQueries({ queryKey: ["company-access", userId] });
      toast.success("Company access updated");
      onOpenChange(false);
    },
    onError: (err: unknown) => toast.error(errorMessage(err, "Could not update company access.")),
  });

  const loadFailed = accessQ.isError || optionsQ.isError;
  const count = (c: AccessChoice, valid: Set<string>) =>
    c.mode === "all" ? "All" : String([...new Set(c.ids)].filter((id) => valid.has(id)).length);

  return (
    <Dialog open={open} onOpenChange={(v) => (save.isPending ? undefined : onOpenChange(v))}>
      <DialogContent className="max-h-[85vh] w-full max-w-xl overflow-y-auto">
        <DialogHeader>
          <div className="flex items-center gap-3">
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-primary to-primary-emphasis text-primary-foreground shadow-[0_4px_14px_-4px_oklch(0.4_0.1_192/0.55)] ring-1 ring-white/10">
              <Building2 className="size-4.5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <DialogTitle>Company access</DialogTitle>
              <DialogDescription className="mt-0.5 flex flex-wrap items-center gap-2">
                <span className="truncate">
                  {user?.displayName || user?.username}
                  {user?.displayName ? ` (${user.username})` : ""}
                </span>
                <span
                  className={cn(
                    "inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold",
                    isAdmin
                      ? "border-success/25 bg-success-soft text-success"
                      : "border-border-strong bg-muted text-muted-foreground",
                  )}
                >
                  {isAdmin ? "Admin" : "User"}
                </span>
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {isAdmin ? (
          <p className="flex items-center gap-2.5 rounded-lg border border-dashed border-border-strong bg-gradient-to-r from-accent/60 to-transparent px-3.5 py-2.5 text-xs text-muted-foreground">
            <Building2 className="size-4 shrink-0 text-primary" aria-hidden="true" />
            Admins can always see every company.
          </p>
        ) : null}

        {loadFailed ? (
          <p
            role="alert"
            className="rounded-lg border border-danger/30 bg-danger-soft px-3.5 py-3 text-[13px] text-danger"
          >
            Company access could not be loaded. Close this window and try again.
          </p>
        ) : !ready ? (
          <LoadingRows />
        ) : (
          <Tabs value={tab} onValueChange={(v) => setTab(v as Kind)}>
            <TabsList>
              <TabsTrigger value="billing">
                Billing companies · {count(billing, validBilling)}
              </TabsTrigger>
              <TabsTrigger value="payroll">
                Payroll companies · {count(payroll, validPayroll)}
              </TabsTrigger>
            </TabsList>
            <TabsContent value="billing" className="pt-3">
              <AccessPanel
                kind="billing"
                companies={billingCompanies}
                choice={billing}
                onChange={setBilling}
                disabled={isAdmin}
              />
            </TabsContent>
            <TabsContent value="payroll" className="pt-3">
              <AccessPanel
                kind="payroll"
                companies={payrollCompanies}
                choice={payroll}
                onChange={setPayroll}
                disabled={isAdmin}
              />
            </TabsContent>
          </Tabs>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={save.isPending}
          >
            {isAdmin ? "Close" : "Cancel"}
          </Button>
          {isAdmin ? null : (
            <Button type="button" onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
              {save.isPending ? (
                <span
                  aria-hidden="true"
                  className="size-4 animate-spin rounded-full border-2 border-current border-t-transparent"
                />
              ) : null}
              Save changes
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
