import { formatTeamScore } from "@/lib/teamScore";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import {
  ArrowRight,
  CalendarCheck,
  GraduationCap,
  PhoneIncoming,
  Trophy,
  UserCheck,
  Users,
} from "lucide-react";
import { formatDistanceToNowStrict } from "date-fns";

import { usePageTitle } from "@/hooks/usePageTitle";
import { useMyDownline } from "@/hooks/useMyDownline";
import { useProductionTargets } from "@/hooks/useAgentMomentum";
import { useAgentIdentity } from "@/hooks/useAgentIdentity";
import { GoalTrackerCard } from "@/components/dashboard/GoalTrackerCard";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { Progress } from "@/components/ui/progress";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { MyDailyStandard } from "@/components/dashboard/MyDailyStandard";
import { ManagerPostCounter } from "@/components/dashboard/ManagerPostCounter";
import { MyReferralLinkCard } from "@/components/agent/MyReferralLinkCard";
import { TeamLookupError } from "@/components/shared/TeamLookupError";

const money = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", maximumFractionDigits: 0,
}).format;

export default function ManagerCommandView() {
  usePageTitle("Manager Command · Galaxy");
  const { data: downlineIds = [] } = useMyDownline();
  const { agentId: myAgentId } = useAgentIdentity();

  const production = useProductionTargets("team");
  const target = production.data;
  const agentRows = target?.agents ?? [];
  const topProducers = agentRows.filter((agent) => agent.month_ap > 0).slice(0, 3);

  // Stuck applicants in downline (no contact 7d+)
  const stuck = useQuery({
    queryKey: ["mgr-stuck", downlineIds.join(",")],
    staleTime: 5 * 60_000,
    enabled: downlineIds.length > 0,
    queryFn: async () => {
      const since = new Date(Date.now() - 7 * 86400000).toISOString();
      const { data } = await supabase
        .from("applications")
        .select("id, first_name, last_name, last_contacted_at")
        .in("assigned_agent_id", downlineIds)
        .or(`last_contacted_at.lt.${since},last_contacted_at.is.null`)
        .limit(20);
      return data ?? [];
    },
  });

  // Upcoming calls scoped to manager
  const calls = useQuery({
    queryKey: ["mgr-upcoming-calls"],
    staleTime: 60_000,
    queryFn: async () => {
      const { data } = await supabase
        .from("v_upcoming_calls")
        .select("id, prospect_name, prospect_phone, start_at, call_type")
        .limit(5);
      return data ?? [];
    },
  });

  return (
    <div className="page-enter px-4 sm:px-6 pb-24 space-y-5">
      <PageHeader
        eyebrow="Manager · Command Center"
        eyebrowIcon={<Users className="h-3 w-3" />}
        title="My downline"
        subtitle="Track production and see which producers need help today."
      />
      <TeamLookupError />
      <MyDailyStandard />

      <Card>
        <CardHeader className="pb-3">
          <CardTitle>Today’s team score</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {production.isPending ? (
            <Skeleton className="h-20 w-full" />
          ) : production.isError || !target ? (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              <p>Team production is unavailable.</p>
              <Button variant="outline" size="sm" onClick={() => void production.refetch()}>Retry</Button>
            </div>
          ) : target.eligible_agents === 0 ? (
            <>
              <p className="text-28 font-bold tabular-nums">{formatTeamScore(target.posted_ap)}</p>
              <p className="text-muted-foreground">Your target starts when an active, licensed producer joins your team.</p>
            </>
          ) : (
            <>
              <p className="text-28 font-bold tabular-nums">{formatTeamScore(target.posted_ap)} <span className="text-16 font-medium text-muted-foreground">of {formatTeamScore(target.target_ap)} target score</span></p>
              <Progress aria-label="Daily team premium progress" value={Math.min(100, target.posted_ap / target.target_ap * 100)} />
              <p className="text-14 text-muted-foreground">{target.eligible_agents} eligible producers × {money(target.per_agent_ap)} daily. {target.hit_agents} reached their individual target.</p>
            </>
          )}
        </CardContent>
      </Card>

      <MyReferralLinkCard />

      {/* MP-303: this manager's own production goal + projected income. */}
      <GoalTrackerCard agentId={myAgentId} />

      <ManagerPostCounter />

      {/* Top tile row — production / top producers / stuck */}
      <div className="grid gap-3 sm:grid-cols-3">
        <Card>
          <CardContent className="p-4">
            <p className="text-12 text-muted-foreground uppercase tracking-wider">Monthly team score</p>
            <p className="text-28 font-bold tabular-nums mt-1">{formatTeamScore(target?.month_ap)}</p>
            <p className="text-12 text-muted-foreground mt-1">
              {target ? `${target.month_deals} posted deals across ${target.eligible_agents} eligible producers` : "Monthly totals unavailable"}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-12 text-muted-foreground uppercase tracking-wider flex items-center gap-1">
              <Trophy className="h-3 w-3 text-primary" /> Top 3 this month
            </p>
            {production.isPending ? (
              <Skeleton className="h-20 w-full mt-2" />
            ) : topProducers.length === 0 ? (
              <p className="text-12 text-muted-foreground mt-3">No deals logged this month yet.</p>
            ) : (
              <div className="space-y-1.5 mt-2">
                {topProducers.map((a, i) => (
                  <div key={a.id} className="flex items-center justify-between text-12">
                    <span className="font-medium truncate">{i + 1}. {a.display_name ?? "Unnamed"}</span>
                    <span className="tabular-nums font-semibold">{money(a.month_ap)}</span>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-4">
            <p className="text-12 text-muted-foreground uppercase tracking-wider">Stuck applicants · 7d+ silent</p>
            {stuck.isLoading ? (
              <Skeleton className="h-9 w-20 mt-1" />
            ) : (
              <p className="text-28 font-bold tabular-nums mt-1">{stuck.data?.length ?? 0}</p>
            )}
            <Button asChild variant="link" className="p-0 h-auto text-12 mt-1">
              <Link to="/dashboard/recruiting">Open applicants <ArrowRight className="h-3 w-3 ml-1" /></Link>
            </Button>
          </CardContent>
        </Card>
      </div>

      {/* Calls today */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-16 flex items-center gap-2">
            <CalendarCheck className="h-4 w-4 text-emerald-600" />
            Upcoming calls
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0 space-y-2">
          {calls.isLoading ? (
            <Skeleton className="h-12 w-full" />
          ) : (calls.data?.length ?? 0) === 0 ? (
            <p className="text-12 text-muted-foreground py-4 text-center">No calls scheduled yet. Your assistant can add events via Google Calendar.</p>
          ) : (
            calls.data?.map((c: any) => (
              <div key={c.id} className="flex items-center justify-between p-2 rounded-md hover:bg-slate-50 dark:hover:bg-muted">
                <div>
                  <p className="text-14 font-medium">{c.prospect_name ?? "Untitled"}</p>
                  <p className="text-11 text-muted-foreground">
                    {formatDistanceToNowStrict(new Date(c.start_at), { addSuffix: true })}
                    {c.prospect_phone ? ` · ${c.prospect_phone}` : ""}
                  </p>
                </div>
                <Button asChild variant="outline" size="sm">
                  <Link to="/dashboard/calls-today">View <ArrowRight className="h-3 w-3 ml-1" /></Link>
                </Button>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      {/* Agents grid */}
      <Card>
        <CardHeader className="pb-3">
          <CardTitle className="text-16 flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-info" />
            Producer targets · {agentRows.length}
          </CardTitle>
        </CardHeader>
        <CardContent className="pt-0">
          {production.isPending ? (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {/* stable-key-allow:skeleton */}
              {[1, 2, 3].map((i) => <Skeleton key={i} className="h-16 w-full" />)}
            </div>
          ) : agentRows.length === 0 ? (
            <p className="text-12 text-muted-foreground py-4 text-center">No eligible producers to display.</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {agentRows.map((a) => (
                <Link
                  key={a.id}
                  to={`/dashboard/agent/${a.id}`}
                  className="flex items-center justify-between p-3 rounded-lg border border-slate-200 dark:border-border hover:bg-slate-50 dark:hover:bg-muted transition-base"
                >
                  <div className="min-w-0">
                    <p className="text-14 font-medium truncate">{a.display_name ?? "Unnamed"}</p>
                    <p className="text-11 text-muted-foreground">
                      {a.month_deals} posted deals this month
                    </p>
                  </div>
                  <span className="tabular-nums text-14 font-semibold text-right">
                    {money(a.today_ap)} / {money(target?.per_agent_ap ?? 0)}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Quick actions */}
      <div className="grid gap-2 sm:grid-cols-3">
        <Button asChild variant="outline" className="justify-between">
          <Link to="/dashboard/call-center">
            <span className="flex items-center gap-2"><PhoneIncoming className="h-4 w-4" /> Call Center</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </Button>
        <Button asChild variant="outline" className="justify-between">
          <Link to="/dashboard/recruiting">
            <span className="flex items-center gap-2"><Users className="h-4 w-4" /> Applicants</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </Button>
        <Button asChild variant="outline" className="justify-between">
          <Link to="/dashboard/training/sales-course">
            <span className="flex items-center gap-2"><GraduationCap className="h-4 w-4" /> Galaxy Course</span>
            <ArrowRight className="h-4 w-4" />
          </Link>
        </Button>
      </div>
    </div>
  );
}
