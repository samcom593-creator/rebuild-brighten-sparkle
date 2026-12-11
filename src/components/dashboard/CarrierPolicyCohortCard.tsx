import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { useProductionRealtime } from "@/hooks/useProductionRealtime";
import { looseSupabase } from "@/lib/looseSupabase";
import { cohortPlacement, parseCarrierPolicyCohort, type CarrierCohortScope, type CarrierPolicyCohort } from "@/lib/carrierPolicyCohort";
import { shiftDateKey } from "@/lib/businessClock";
import { Button } from "@/components/ui/button";

const LABELS: Record<CarrierCohortScope, string> = { personal: "Personal", downline: "Downline only", agency: "Agency" };
const money = (n: number | null) => n === null ? "Unavailable" : new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(n);

const dayText = (iso: string) => new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" }).format(new Date(`${iso}T00:00:00Z`));

/**
 * Plain words on purpose (Sam, 2026-12-08: the agent dashboards read "horrible"). The same facts as before:
 * what was posted, how many the carrier has, what is in force and paying, and a placement rate only when every
 * application has an answer. Annual premium is never called money received.
 */
export function CarrierPolicyCohortView({ data, scope = "personal", hidden = false }: { data: CarrierPolicyCohort; scope?: CarrierCohortScope; hidden?: boolean }) {
  const totals = data.scopes[scope];
  if (!totals) return <p className="text-sm text-muted-foreground">This production scope is unavailable to this account.</p>;
  const placement = cohortPlacement(totals);
  const show = (value: number | string) => hidden ? "Hidden" : String(value);
  const last = shiftDateKey(data.window.end_exclusive, -1);
  const waiting = totals.posted_policies - totals.payment_supported_policies;
  const policies = (n: number) => `${n} ${n === 1 ? "policy" : "policies"}`;
  const read = totals.oldest_observed_on
    ? `${dayText(totals.oldest_observed_on)}${totals.newest_observed_on && totals.newest_observed_on !== totals.oldest_observed_on ? ` to ${dayText(totals.newest_observed_on)}` : ""}`
    : null;
  const doubts = [
    totals.ambiguous_policies > 0 ? `${policies(totals.ambiguous_policies)} matched more than one carrier record` : null,
    totals.conflicting_policies > 0 ? `${policies(totals.conflicting_policies)} show two different statuses` : null,
  ].filter(Boolean).join("; ");
  return <div className="space-y-3">
    <p className="text-xs text-muted-foreground">{LABELS[scope]} applications posted on this site {data.window.start === last ? `on ${dayText(last)}` : `${dayText(data.window.start)} to ${dayText(last)}`}, checked against the carriers' records.</p>
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {[
        { label: "Posted", value: totals.posted_policies, note: `${money(totals.posted_ap)} annual premium` },
        { label: "Found at the carrier", value: `${totals.matched_policies} of ${totals.posted_policies}`, note: totals.unmatched_policies > 0 ? `${totals.unmatched_policies} not found yet` : "Every application found" },
        { label: "In force", value: totals.in_force_policies, note: "Active with the carrier" },
        { label: "Paying", value: money(totals.paying_status_ap), note: `${policies(totals.paying_status_policies)} · annual premium` },
      ].map(metric => <div key={metric.label} className="min-w-0 rounded-xl border border-border bg-background/50 p-3"><p className="text-xs text-muted-foreground">{metric.label}</p><p className="mt-1 text-xl font-semibold tabular-nums">{show(metric.value)}</p><p className="mt-1 text-xs text-muted-foreground">{show(metric.note)}</p></div>)}
    </div>
    <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" aria-label="Matched carrier outcomes">
      {[
        ["Pending", totals.pending_policies], ["Declined or not taken", totals.not_placed_policies],
        ["At risk", totals.at_risk_policies], ["Lapsed or cancelled", totals.lapsed_policies],
      ].map(([label, value]) => <p key={label} className="flex items-center justify-between gap-2 rounded-lg bg-muted/35 px-3 py-2"><span className="text-muted-foreground">{label}</span><strong>{show(value)}</strong></p>)}
    </div>
    <p className="text-sm">
      {hidden ? "Placement hidden."
        : placement.percent !== null ? <>Placement <strong>{`${placement.percent}%`}</strong>: {totals.paying_status_policies} of {totals.posted_policies} posted applications are paying.</>
        : totals.posted_policies === 0 ? "No applications were posted in these dates."
        : `Placement shows once every application has an answer from the carrier. ${waiting} of ${totals.posted_policies} still waiting.`}
    </p>
    <p className="text-xs text-muted-foreground">{hidden ? "Carrier matching and coverage counts hidden." : `${read ? `Carrier records read ${read}.` : "No carrier record has been read for these applications yet."} Annual premium is a year of premium, not money received or commission paid.${doubts ? ` ${doubts}.` : ""}`}</p>
  </div>;
}

/** Shared by Dashboard and Finances; response identity and period are validated before display. */
export function CarrierPolicyCohortCard({ agentId, start, endExclusive, scope, hidden = false }: {
  agentId?: string | null; start: string; endExclusive: string; scope?: CarrierCohortScope; hidden?: boolean;
}) {
  const { user } = useAuth();
  const today = useBusinessToday();
  const [chosen, setChosen] = useState<CarrierCohortScope | null>(null);
  const query = useQuery({
    queryKey: ["production-policy-cohort", user?.id, agentId ?? null, start, endExclusive, today],
    enabled: Boolean(user?.id), staleTime: 120_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc("production_policy_cohort", { p_start: start, p_end: endExclusive, p_agent_id: agentId ?? null });
      if (error) throw error;
      return parseCarrierPolicyCohort(data, { userId: user!.id, agentId, start, endExclusive });
    },
  });
  useProductionRealtime(() => { if (user?.id) void query.refetch({ cancelRefetch: false }); }, 800);
  const currentScope = agentId ? "personal" : chosen ?? scope ?? (query.data?.scopes.agency ? "agency" : "personal");
  return <section aria-label="Issued, paid and placement evidence" className="space-y-4 rounded-xl border border-border bg-card p-4">
    <header className="flex flex-wrap items-start justify-between gap-3"><div><h3 className="text-base font-semibold">Placed with the carrier</h3><p className="mt-1 text-xs text-muted-foreground">What was posted, and what the carrier shows for it.</p></div><Button variant="outline" size="sm" onClick={() => void query.refetch({ cancelRefetch: false })}>Refresh outcomes</Button></header>
    {!agentId && query.data && <div className="flex flex-wrap gap-2" role="group" aria-label="Policy outcome scope">{(["personal", "downline", "agency"] as const).filter(key => query.data!.scopes[key]).map(key => <Button key={key} size="sm" variant={key === currentScope ? "default" : "outline"} aria-pressed={key === currentScope} onClick={() => setChosen(key)}>{LABELS[key]}</Button>)}</div>}
    {query.isLoading ? <p className="text-sm text-muted-foreground">Matching posted applications to carrier outcomes…</p> : !query.data ? <p role="status" className="text-sm text-muted-foreground">Carrier matching could not be verified. Placement and payment figures are unavailable.</p> : <>
      {query.isError && <p role="status" className="text-xs text-destructive">Latest refresh failed. Showing the last verified cohort read.</p>}
      <CarrierPolicyCohortView data={query.data} scope={currentScope} hidden={hidden} />
    </>}
    {!agentId && <Link to="/dashboard/finances" className="inline-block text-xs font-semibold text-primary underline">Open policy and commission details</Link>}
  </section>;
}
