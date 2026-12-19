import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { toast } from "sonner";
import { RequireView } from "@/components/app/RequireView";
import { EmptyState, Panel, PanelHeader } from "@/components/app/Panel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Button } from "@/components/ui/button";
import { Skeleton, SkeletonRows } from "@/components/ui/skeleton";
import { StatsFilters } from "@/components/app/companyStats/StatsFilters";
import { BillingStatsView } from "@/components/app/companyStats/BillingStatsView";
import { PayrollStatsView } from "@/components/app/companyStats/PayrollStatsView";
import { ProjectionView } from "@/components/app/companyStats/ProjectionView";
import { getCompanyStats, getStatsOptions } from "@/lib/actions/companyStats";
import type { StatsKind } from "@/lib/companyStats/data";
import { DEFAULT_PERIOD } from "@/lib/companyStats/format";
import { formatDate } from "@/lib/ledger/calc";
import { errorMessage } from "@/lib/payroll/queries";
import { unwrap } from "@/lib/unwrap";
import { cn } from "@/lib/utils";

export const Route = createFileRoute("/company-stats/")({
  head: () => ({
    meta: [
      { title: "Company Stats — LedgerFlow" },
      {
        name: "description",
        content: "Monthly and all-time invoices, payroll hours and pay for each company.",
      },
    ],
  }),
  component: CompanyStatsPage,
});

function CompanyStatsPage() {
  return (
    <RequireView module="reports">
      <CompanyStatsContent />
    </RequireView>
  );
}

function StatsSkeleton() {
  return (
    <div role="status" aria-label="Loading company figures" className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
        {Array.from({ length: 6 }, (_, i) => (
          <Skeleton key={i} className="h-28 w-full" />
        ))}
      </div>
      <Skeleton className="h-64 w-full" />
      <Panel>
        <SkeletonRows rows={6} />
      </Panel>
      <span className="sr-only">Loading…</span>
    </div>
  );
}

function CompanyStatsContent() {
  // Choices live in component state only (no browser storage). Each tab keeps its own company.
  const [tab, setTab] = useState<StatsKind | "projection">("billing");
  const [billingCompany, setBillingCompany] = useState<string | null>(null);
  const [billingClient, setBillingClient] = useState<string | null>(null);
  const [payrollCompany, setPayrollCompany] = useState<string | null>(null);
  const [months, setMonths] = useState<number>(DEFAULT_PERIOD);

  const optionsQ = useQuery({
    queryKey: ["companyStats", "options"],
    queryFn: () => unwrap(getStatsOptions()),
    staleTime: 60_000,
  });
  const options = optionsQ.data;

  // Only offer (and use) a tab the user may see.
  // The projection tab is a billing view: it uses the billing company / client filters.
  const wantedKind: StatsKind = tab === "projection" ? "billing" : tab;
  const kind: StatsKind = !options
    ? wantedKind
    : wantedKind === "billing" && !options.canSeeBilling && options.canSeePayroll
      ? "payroll"
      : wantedKind === "payroll" && !options.canSeePayroll && options.canSeeBilling
        ? "billing"
        : wantedKind;
  const projectionOn = tab === "projection" && kind === "billing";
  const kindAllowed = options
    ? kind === "billing"
      ? options.canSeeBilling
      : options.canSeePayroll
    : false;

  const companyId = kind === "billing" ? billingCompany : payrollCompany;
  const clientId = kind === "billing" ? billingClient : null;

  const statsQ = useQuery({
    queryKey: ["companyStats", "stats", kind, companyId, clientId, months],
    queryFn: () => unwrap(getCompanyStats({ data: { kind, companyId, clientId, months } })),
    enabled: kindAllowed && !projectionOn,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    if (statsQ.error)
      toast.error(errorMessage(statsQ.error, "The company figures could not be loaded."));
  }, [statsQ.error]);

  const companies = useMemo(
    () => (options ? (kind === "billing" ? options.billing : options.payroll) : []),
    [options, kind],
  );
  const companyName = companies.find((c) => c.id === companyId)?.name ?? null;

  function changeCompany(id: string | null) {
    if (kind === "billing") {
      setBillingCompany(id);
      setBillingClient(null); // clients belong to a company, so the old choice no longer applies
    } else {
      setPayrollCompany(id);
    }
  }

  if (optionsQ.isPending) {
    return (
      <div className="space-y-5">
        <Panel>
          <PanelHeader
            title="Company Stats"
            description="Monthly and all-time figures for each company"
          />
          <div className="p-4">
            <StatsSkeleton />
          </div>
        </Panel>
      </div>
    );
  }

  if (optionsQ.isError || !options) {
    return (
      <Panel>
        <PanelHeader
          title="Company Stats"
          description="Monthly and all-time figures for each company"
        />
        <EmptyState
          title="Company Stats could not be loaded"
          description={errorMessage(optionsQ.error, "Please try again.")}
          action={
            <Button size="sm" variant="outline" onClick={() => void optionsQ.refetch()}>
              Try again
            </Button>
          }
        />
      </Panel>
    );
  }

  if (!options.canSeeBilling && !options.canSeePayroll) {
    return (
      <Panel>
        <PanelHeader
          title="Company Stats"
          description="Monthly and all-time figures for each company"
        />
        <EmptyState
          title="You don't have access to any company figures"
          description="Company Stats needs Reports access together with Invoices access (billing) or Payroll access (payroll). Ask an administrator if you need it."
        />
      </Panel>
    );
  }

  const data = statsQ.data;
  // keepPreviousData can hand us the other tab's result for a moment: never draw it under this tab.
  const current = data && data.kind === kind ? data : null;
  const fetching = statsQ.isFetching;

  let body;
  if (statsQ.isError && !current) {
    body = (
      <Panel>
        <EmptyState
          title="The figures could not be loaded"
          description={errorMessage(statsQ.error, "Please try again.")}
          action={
            <Button size="sm" variant="outline" onClick={() => void statsQ.refetch()}>
              Try again
            </Button>
          }
        />
      </Panel>
    );
  } else if (!current) {
    body = <StatsSkeleton />;
  } else if (current.kind === "billing") {
    body = (
      <div className="space-y-3">
        <p className="text-xs text-muted-foreground">
          Outstanding and overdue are as of {formatDate(current.asOf)}.
        </p>
        <BillingStatsView
          data={current}
          companyName={companyName}
          clientId={clientId}
          onPickClient={setBillingClient}
        />
      </div>
    );
  } else {
    body = (
      <PayrollStatsView
        data={current}
        companyName={companyName}
        companyId={companyId}
        onPickCompany={setPayrollCompany}
      />
    );
  }

  return (
    <div className="space-y-5">
      <Tabs
        value={projectionOn ? "projection" : kind}
        onValueChange={(v) =>
          setTab(v === "payroll" ? "payroll" : v === "projection" ? "projection" : "billing")
        }
      >
        <Panel>
          <PanelHeader
            title="Company Stats"
            description="Monthly and all-time figures for each company"
          />
          <div className="px-4 pt-1">
            <TabsList className="w-full">
              {options.canSeeBilling ? (
                <TabsTrigger value="billing">Billing companies</TabsTrigger>
              ) : null}
              {options.canSeeBilling ? (
                <TabsTrigger value="projection">Payment projection</TabsTrigger>
              ) : null}
              {options.canSeePayroll ? (
                <TabsTrigger value="payroll">Payroll companies</TabsTrigger>
              ) : null}
            </TabsList>
          </div>
          <StatsFilters
            kind={kind}
            companies={companies}
            clients={options.clients}
            companyId={companyId}
            clientId={clientId}
            months={months}
            onCompanyChange={changeCompany}
            onClientChange={setBillingClient}
            onMonthsChange={setMonths}
          />
        </Panel>

        {options.canSeeBilling ? (
          <TabsContent value="billing" className="mt-5">
            <div aria-busy={fetching} className={cn(fetching && "opacity-60 transition-opacity")}>
              {body}
            </div>
          </TabsContent>
        ) : null}
        {options.canSeeBilling ? (
          <TabsContent value="projection" className="mt-5">
            {projectionOn ? (
              <ProjectionView
                companyId={companyId}
                clientId={clientId}
                months={months}
                companyName={companyName}
              />
            ) : null}
          </TabsContent>
        ) : null}
        {options.canSeePayroll ? (
          <TabsContent value="payroll" className="mt-5">
            <div aria-busy={fetching} className={cn(fetching && "opacity-60 transition-opacity")}>
              {body}
            </div>
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
