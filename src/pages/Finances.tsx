import OwnerDebt from "@/components/finances/OwnerDebt";
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { BookOpen, ReceiptText, Users, Wallet } from "lucide-react";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useAuth } from "@/hooks/useAuth";
import { isSamEmail } from "@/lib/samOnly";
import { useRolePreview } from "@/hooks/useRolePreview";
import { PersonalPolicyBook } from "@/components/finances/PersonalPolicyBook";
import { MoneyHero } from "@/components/finances/MoneyHero";
import { PageHeader } from "@/components/ui/page-header";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { QueryState } from "@/components/ui/query-state";
import { cn } from "@/lib/utils";

const FinanceManagement = lazy(() => import("@/components/finances/FinanceManagement"));
const CommissionsDashboard = lazy(() => import("@/components/finances/CommissionsDashboard")
  .then(({ CommissionsDashboard }) => ({ default: CommissionsDashboard })));

export type FinanceTab = "personal" | "policies" | "overrides" | "management";

/** Pure workspace presentation, also used by isolated visual QA. */
export function FinanceWorkspaceView({ tab, onTabChange, canManage, children }: {
  tab: FinanceTab;
  onTabChange: (tab: FinanceTab) => void;
  canManage: boolean;
  children: ReactNode;
}) {
  const visibleTab = (tab === "management" || tab === "overrides") && !canManage ? "policies" : tab;
  const sections = [
    { id: "policies", label: "Policy book", hint: "Carrier status", icon: BookOpen },
    { id: "personal", label: "Commissions", hint: "Payments and estimates", icon: ReceiptText },
    ...(canManage ? [{ id: "overrides", label: "Overrides", hint: "Downline and agency estimates", icon: Wallet }, { id: "management", label: "Management", hint: "Agency reconciliation", icon: Users }] : []),
  ];
  return (
    <div className="page-enter mx-auto w-full max-w-7xl px-4 pb-24 pt-2 sm:px-6">
      <PageHeader title="Finances" subtitle="Review policy status, commission payments, and estimates."
        accent="blue" tone="cool" icon={<ReceiptText className="size-4" aria-hidden />} />
      <Tabs value={visibleTab} onValueChange={value => {
        if (value === "personal" || value === "policies" || ((value === "management" || value === "overrides") && canManage)) onTabChange(value);
      }} className="grid min-w-0 gap-4 lg:grid-cols-[minmax(12rem,15rem)_minmax(0,1fr)] lg:gap-7">
        <TabsList aria-label="Finance sections" className={cn("grid h-auto w-full items-stretch gap-0.5 rounded-none border-b border-border bg-transparent p-0 lg:sticky lg:top-3 lg:self-start lg:grid-cols-1 lg:border-b-0 lg:border-r lg:pr-3", canManage ? "grid-cols-2 sm:grid-cols-4 lg:grid-cols-1" : "grid-cols-2 lg:grid-cols-1")}>
          {sections.map(({ id, label, hint, icon: Icon }) => (
            <TabsTrigger key={id} value={id} aria-label={label}
              className="flex min-h-12 min-w-0 flex-col gap-1 whitespace-normal rounded-none border-b-2 border-transparent p-2 text-center text-xs font-semibold text-muted-foreground shadow-none data-[state=active]:border-info data-[state=active]:bg-info/5 data-[state=active]:text-foreground data-[state=active]:shadow-none sm:text-sm lg:min-h-16 lg:flex-row lg:justify-start lg:gap-3 lg:border-b-0 lg:border-l-2 lg:px-3 lg:text-left">
              <Icon className="h-4 w-4 shrink-0" aria-hidden />
              <span>
                <span className="block">{label}</span>
                <span className="hidden text-xs font-normal text-muted-foreground lg:block">{hint}</span>
              </span>
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent className="mt-0 min-w-0" value={visibleTab}>{children}</TabsContent>
      </Tabs>
    </div>
  );
}

export default function Finances() {
  usePageTitle("Finances · Galaxy");
  const { user, isAdmin, isLoading } = useAuth();
  const { isPreviewing } = useRolePreview();
  const [searchParams, setSearchParams] = useSearchParams();
  const requestedTab = searchParams.get("tab");
  const tab: FinanceTab = requestedTab === "commissions" || requestedTab === "personal" ? "personal" : requestedTab === "management" || requestedTab === "overrides" ? requestedTab : "policies";
  const canManage = Boolean(user && isAdmin && !isLoading && !isPreviewing);
  const activeTab = (tab === "management" || tab === "overrides") && !canManage ? "policies" : tab;
  const setTab = (next: FinanceTab) => setSearchParams(previous => {
    const params = new URLSearchParams(previous);
    params.set("tab", next === "personal" ? "commissions" : next);
    return params;
  }, { replace: true });

  useEffect(() => {
    if (isLoading || (requestedTab !== "management" && requestedTab !== "overrides") || canManage) return;
    setSearchParams(previous => {
      const params = new URLSearchParams(previous);
      params.set("tab", "policies");
      return params;
    }, { replace: true });
  }, [isLoading, requestedTab, canManage, setSearchParams]);

  return (
    <FinanceWorkspaceView tab={activeTab} onTabChange={setTab} canManage={canManage}>
      {user && !isLoading && !isPreviewing && <MoneyHero onViewPolicies={() => setTab("policies")} />}
      {canManage && isSamEmail(user?.email) && <OwnerDebt />}
      <Suspense fallback={<QueryState status="loading" label="your finances" />}>
        {!user || isLoading ? <QueryState status="loading" label="your finances" /> : (activeTab === "management" || activeTab === "overrides") && canManage ? (
          <FinanceManagement key={`${user.id}:${activeTab}`} viewerId={user.id} showOwnerForecast={isSamEmail(user.email)} overridesOnly={activeTab === "overrides"} />
        ) : activeTab === "policies" ? (
          <PersonalPolicyBook key={user.id} onViewPayments={() => setTab("personal")} />
        ) : (
          <CommissionsDashboard key={user.id} embedded onViewPolicies={() => setTab("policies")} />
        )}
      </Suspense>
    </FinanceWorkspaceView>
  );
}
