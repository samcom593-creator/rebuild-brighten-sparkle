/**
 * LeadsWaitingCard, first thing on a producer's Home (MP-BEST-3, 2026-11-19).
 *
 * The producer plan stays useful between calls. Compact cards show only leads still waiting.
 * No leads, or every lead worked: nothing renders, never an empty shell. A failed read says so in one line instead of
 * passing for "no leads".
 */
import { AgentDayPlan } from "./AgentDayPlan";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, PhoneCall } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { Skeleton } from "@/components/ui/skeleton";
import { MY_LEADS_QUERY_KEY, fetchMyLeads, leadsWaitingSummary, assignedPosSource } from "@/lib/myLeads";
import { useLeadAccess } from "@/hooks/useLeadAccess";

const leads = (n: number) => `${n} lead${n === 1 ? "" : "s"}`;

/**
 * The plan sits at the top of Home and always draws once its reads finish, so it holds its space until then.
 * Drawing nothing first pushed the whole page down 399px on a phone. The compact card can end up empty, so it holds none.
 */
const planPlaceholder = <Skeleton data-testid="day-plan-loading" className="h-[24rem] w-full rounded-2xl md:h-[14.5rem]" />;

export function LeadsWaitingCard({ withPlan = false }: { withPlan?: boolean }) {
  const access = useLeadAccess();
  const q = useQuery({ queryKey: MY_LEADS_QUERY_KEY, queryFn: () => fetchMyLeads(), staleTime: 30_000,
    refetchOnWindowFocus: true, enabled: !access.isError && access.data?.allowed === true });
  if (access.isPending) return withPlan ? planPlaceholder : null;
  if (access.isError) return <p role="status" className="rounded-lg border border-border/60 px-4 py-3 text-sm text-muted-foreground">
    Lead access couldn’t be checked. <Link to="/dashboard/my-leads" className="font-medium text-primary hover:underline">Check Leads access</Link>.
  </p>;
  if (!access.data?.allowed) return <GlassCard className="space-y-2 border-primary/40 p-4">
    <h2 className="text-base font-semibold">Get ready for Leads</h2>
    <p className="text-sm text-muted-foreground">{access.data?.license_required && !access.data.license_verified ? "Complete your license verification to continue." : access.data?.course_required && !access.data.course_complete ? "Finish the required course steps to continue." : "Lead access is paused. Check your access status before starting a new call."}</p>
    <Button asChild variant="outline" className="min-h-11"><Link to="/dashboard/my-leads">Review Leads requirements</Link></Button>
  </GlassCard>;
  if (q.isError) {
    return (
      <p role="status" className="rounded-lg border border-border/60 px-4 py-3 text-sm text-muted-foreground" data-testid="leads-waiting-error">
        Your leads did not load. <Link to="/dashboard/my-leads" className="font-medium text-primary hover:underline">Open My Leads</Link> to try again.
      </p>
    );
  }
  // Require an explicit open window before recommending calls on the plan.
  const rows = withPlan ? (q.data ?? []).map(r => r.callable_now == null ? { ...r, callable_now: false } : r) : q.data ?? [];
  // Re-evaluate due times on the existing access refresh without adding another timer.
  const now = Math.max(Date.now(), access.dataUpdatedAt || 0);
  const w = leadsWaitingSummary(rows, now);
  if (q.isPending) return withPlan ? planPlaceholder : null;
  if (!withPlan && w.open === 0) return null;
  const posWaiting = leadsWaitingSummary(rows.filter(row => assignedPosSource(row) !== null), now).toCall;

  if (withPlan) return <AgentDayPlan waiting={w} pos={posWaiting} refreshing={q.isFetching}
    refresh={() => void q.refetch()} />;

  const detail = [
    w.callbacks > 0 ? `${w.callbacks} follow-up${w.callbacks === 1 ? "" : "s"} due` : null,
    w.followupsWithoutTime > 0 ? `${w.followupsWithoutTime} follow-up${w.followupsWithoutTime === 1 ? " needs" : "s need"} an agreed time` : null,
    w.neverCalled > 0 ? `${w.neverCalled} awaiting a first outcome` : null,
    w.toCall > 0 && w.closedHours > 0 ? `${w.closedHours} more open later` : null,
    w.scheduled > 0 ? `${w.scheduled} scheduled for later` : null,
    w.held > 0 ? `${w.held} held for review` : null,
  ].filter(Boolean).join(" · ");

  return (
    <GlassCard className="flex flex-wrap items-center justify-between gap-3 border-primary/40 bg-primary/5 p-4" data-testid="leads-waiting">
      <div className="flex min-w-0 items-center gap-3">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary" aria-hidden="true">
          <PhoneCall className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="text-base font-semibold leading-tight">
            {w.toCall > 0 ? `${leads(w.toCall)} to work` : w.closedHours > 0 ? `Calling hours are closed for your ${leads(w.closedHours)}`
              : w.scheduled > 0 ? `${leads(w.scheduled)} scheduled for later` : `${leads(w.held)} held for review`}
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            {detail || "Open My Leads to check the next available calling time."}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap gap-2">
        {posWaiting > 0 && <Button asChild variant="outline" className="h-11 sm:h-10">
          <Link to="/dashboard/my-leads?category=pos">{posWaiting.toLocaleString()} POS ready</Link>
        </Button>}
        <Button asChild className="h-11 sm:h-10">
          <Link to="/dashboard/my-leads">{w.toCall > 0 ? "Work my leads" : "See my leads"} <ArrowRight className="ml-1.5 h-4 w-4" aria-hidden="true" /></Link>
        </Button>
      </div>
    </GlassCard>
  );
}

export default LeadsWaitingCard;
