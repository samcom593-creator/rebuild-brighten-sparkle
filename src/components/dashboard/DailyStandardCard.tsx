/**
 * DailyStandardCard (MP-DAILY-STANDARD, 2026-11-29): the owner's daily floor on his first screen.
 *
 * Sam: "minimum of 2 licensed hires every day, $14,000 production a day, every producer at least
 * 1 deal a day. Show me how many people should be in the dashboard, in the meetings, and how to get
 * everyone to hit their markers."
 *
 * Contract:
 *   - source: fn_daily_standard() (definer, owner/admin only). Goals come from system_settings
 *     (hire_goal_daily, production_goal_daily, producer_deal_goal_daily), never from this file.
 *   - production truth is v_production_canonical; this card never recomputes money.
 *   - a "licensed hire" is a new licensed agent row that is not an import.
 */
import { useQuery } from "@tanstack/react-query";
import { Banknote, ChevronRight, Flag, Target, UserPlus, Users } from "lucide-react";
import { useProductionTargets } from "@/hooks/useAgentMomentum";
import { supabase } from "@/integrations/supabase/client";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export type DailyStandard = {
  error?: string;
  today: string;
  label: string | null;
  goals: { ap_per_day: number; base_ap_per_day?: number; hire_premium_bonus?: number; hires_per_day: number; deals_per_producer: number };
  today_actual: { ap: number; deals: number; hires: number; producers_hit: number };
  mtd: {
    ap: number; deals: number; hires: number;
    biz_days_elapsed: number; biz_days_remaining: number; days_elapsed: number;
    ap_should_be: number; hires_should_be: number;
    ap_pace_pct: number | null; hires_pace_pct: number | null;
  };
  what_it_takes: {
    avg_deal: number; producers_needed: number; producers_30d: number; active_licensed: number;
    silent_licensed_30d: number; apps_30d: number; interviews_30d: number; hires_30d: number;
    interviews_per_day_needed: number | null; apps_per_day_needed: number | null;
    interviews_today: number; interviews_tomorrow: number; meeting_due: number;
  };
  producers: Array<{ agent_id: string; name: string; deals_today: number; deals_7d: number; ap_mtd: number; last_deal: string | null }>;
};

type RpcFn<T> = (fn: string) => PromiseLike<{ data: T | null; error: { message: string } | null }>;

const DAILY_STANDARD_QUERY_KEY = ["daily-standard"] as const;

const money = (n: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(Number(n) || 0);
const num = (n: number | null | undefined) => (n == null ? "—" : new Intl.NumberFormat("en-US").format(Number(n)));

function Tile({ icon, title, actual, goal, hit, sub }: { icon: React.ReactNode; title: string; actual: string; goal: string; hit: boolean; sub: string }) {
  return (
    <div className={cn("min-w-0 rounded-lg border p-2 sm:p-3", hit ? "border-primary/40 bg-primary/5" : "border-border bg-card")}>
      <div className="flex flex-wrap items-center justify-between gap-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">{icon} {title}</span>
        {hit && <Badge variant="outline" className="border-primary/40 text-[10px] text-primary">Hit</Badge>}
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-1.5">
        <span className="text-lg font-semibold tabular-nums sm:text-xl">{actual}</span>
        <span className="text-xs text-muted-foreground">of {goal}</span>
      </div>
      <div className="mt-1 text-xs text-muted-foreground">{sub}</div>
    </div>
  );
}

export function DailyStandardCard({ compact = false, verifiedHires, verifiedProducers, today, details, onDetails, onProduction }: {
  compact?: boolean;
  verifiedHires?: number;
  verifiedProducers?: number;
  today?: string;
  details?: "hires" | "producers" | null;
  onDetails?: (metric: "hires" | "producers") => void;
  onProduction?: () => void;
} = {}) {
  const targets = useProductionTargets("agency", compact);
  const q = useQuery({
    queryKey: [...DAILY_STANDARD_QUERY_KEY, today],
    staleTime: 60_000,
    queryFn: async (): Promise<DailyStandard | null> => {
      const { data, error } = await (supabase.rpc as unknown as RpcFn<DailyStandard>)("fn_daily_standard");
      if (error) throw error;
      if (!data || data.error || !data.goals || !data.today_actual || !data.what_it_takes || !data.mtd || !Array.isArray(data.producers)) {
        return null;
      }
      return data;
    },
  });

  if (q.isLoading) return <Skeleton className="h-64 w-full rounded-xl" />;
  if (q.isError || !q.data) {
    return (
      <Card>
        <CardHeader><CardTitle className="text-base">Today's standard</CardTitle></CardHeader>
        <CardContent className="text-sm text-muted-foreground">Couldn't load today's numbers. Pull to refresh.</CardContent>
      </Card>
    );
  }

  const d = q.data;
  const g = d.goals;
  const t = d.today_actual;
  const w = d.what_it_takes;
  const m = d.mtd;
  const apPct = Math.max(0, Math.min(100, g.ap_per_day > 0 ? (t.ap / g.ap_per_day) * 100 : 0));
  const listedProducersHit = d.producers.filter((p) => p.deals_today >= g.deals_per_producer).length;
  const producersHit = compact ? verifiedProducers : listedProducersHit;
  const hiresToday = compact ? verifiedHires : t.hires;
  const producersShort = Math.max(0, w.producers_needed - (producersHit ?? 0));

  if (compact) {
    const atPremiumTarget = t.ap >= g.ap_per_day;
    return (
      <section aria-labelledby="owner-daily-targets" data-testid="daily-standard" className="galaxy-production-target overflow-hidden rounded-xl border border-border bg-card">
        <div className="grid lg:grid-cols-[minmax(0,1.45fr)_minmax(0,1fr)]">
          <div className="galaxy-production-target__amount min-w-0 border-l-4 px-5 py-5 sm:px-6"
            data-goal-hit={atPremiumTarget}
            style={{ "--production-art": 'url("/img/recruiting-reference-background.webp")' } as React.CSSProperties}>
            <h2 id="owner-daily-targets" className="relative flex items-center gap-2 text-sm font-semibold">
              <Banknote className="size-5 shrink-0" aria-hidden /> Today's posted annual premium
            </h2>
            <p className="relative mt-2 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <span className="galaxy-production-target__number">{money(t.ap)}</span>
              <span className="text-sm text-muted-foreground">of {money(g.ap_per_day)} target</span>
            </p>
            {(g.hire_premium_bonus ?? 0) > 0 && <p className="relative mt-1 text-xs text-muted-foreground">
              {money(g.base_ap_per_day ?? (g.ap_per_day - (g.hire_premium_bonus ?? 0)))} base + {money(g.hire_premium_bonus ?? 0)} from today’s hires
            </p>}
            <Progress value={apPct} className="galaxy-production-target__meter mt-4 h-3" aria-label="Progress toward daily posted annual premium target" />
            <div className="relative mt-2 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <p className="text-base font-extrabold">
                {atPremiumTarget ? "Daily premium target reached" : `${money(Math.max(0, g.ap_per_day - t.ap))} remaining today`}
              </p>
              <p className="text-sm font-bold tabular-nums text-muted-foreground">{Math.round(apPct)}% of target</p>
            </div>
            {onProduction && <button type="button" onClick={onProduction} className="mt-2 inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-foreground underline-offset-4 hover:underline">
              View today's production <ChevronRight className="size-4" aria-hidden />
            </button>}
            {targets.data && <p className="mt-2 text-sm text-muted-foreground">{num(targets.data.agency_baseline_producers)} producers at {money(targets.data.per_agent_ap)} each cover the agency target.</p>}
          </div>
          <dl className="grid grid-cols-2 divide-x divide-border border-t border-border lg:border-l lg:border-t-0">
            <div className="min-w-0 px-4 py-4 sm:px-5 sm:py-5">
              <dt className="text-sm font-semibold text-muted-foreground">
                {onDetails ? <button type="button" onClick={() => onDetails("hires")} aria-expanded={details === "hires"} aria-controls={details === "hires" ? "owner-daily-details" : undefined} className="flex min-h-11 w-full items-center justify-between gap-1 text-left font-semibold text-foreground underline-offset-4 hover:underline">
                  Licensed hires <ChevronRight className="size-4 shrink-0" aria-hidden />
                </button> : "Licensed hires"}
              </dt>
              <dd className="mt-1 font-semibold tabular-nums"><span className="text-2xl">{num(hiresToday)}</span> <span className="text-xs text-muted-foreground">/ {num(g.hires_per_day)}</span></dd>
              <dd className="mt-1 text-xs text-muted-foreground">{hiresToday == null ? "Verifying hires" : hiresToday >= g.hires_per_day ? "Target reached" : `${num(g.hires_per_day - hiresToday)} to go`}</dd>
            </div>
            <div className="min-w-0 px-4 py-4 sm:px-5 sm:py-5">
              <dt className="text-sm font-semibold text-muted-foreground">
                {onDetails ? <button type="button" onClick={() => onDetails("producers")} aria-expanded={details === "producers"} aria-controls={details === "producers" ? "owner-daily-details" : undefined} className="flex min-h-11 w-full items-center justify-between gap-1 text-left font-semibold text-foreground underline-offset-4 hover:underline">
                  Producers at goal <ChevronRight className="size-4 shrink-0" aria-hidden />
                </button> : "Producers at goal"}
              </dt>
              <dd className="mt-1 font-semibold tabular-nums"><span className="text-2xl">{num(producersHit)}</span> <span className="text-xs text-muted-foreground">/ {num(w.producers_needed)}</span></dd>
              <dd className="mt-1 text-xs text-muted-foreground">{producersHit == null ? "Verifying production" : producersShort === 0 ? "Target reached" : `${num(producersShort)} more at ${num(g.deals_per_producer)} ${g.deals_per_producer === 1 ? "deal" : "deals"} each`}</dd>
            </div>
          </dl>
        </div>
      </section>
    );
  }

  return (
    <Card className="overflow-hidden" data-testid="daily-standard">
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-2">
          <CardTitle className="text-base flex items-center gap-2"><Flag className="h-4 w-4 text-primary" /> Today's standard</CardTitle>
          <span className="text-xs text-muted-foreground">{m.biz_days_remaining} selling {m.biz_days_remaining === 1 ? "day" : "days"} left this month</span>
        </div>
        {d.label ? <p className="text-xs text-muted-foreground">{d.label}</p> : null}
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-3">
          <Tile
            icon={<Target className="h-3.5 w-3.5" />}
            title="Posted AP"
            actual={money(t.ap)}
            goal={money(g.ap_per_day)}
            hit={t.ap >= g.ap_per_day}
            sub={`${money(Math.max(0, g.ap_per_day - t.ap))} to go`}
          />
          <Tile
            icon={<UserPlus className="h-3.5 w-3.5" />}
            title="Licensed hires"
            actual={num(hiresToday)}
            goal={num(g.hires_per_day)}
            hit={hiresToday != null && hiresToday >= g.hires_per_day}
            sub={hiresToday == null ? "Verifying hires" : `${num(Math.max(0, g.hires_per_day - hiresToday))} to go`}
          />
          <Tile
            icon={<Users className="h-3.5 w-3.5" />}
            title={`Producers at ${g.deals_per_producer} ${g.deals_per_producer === 1 ? "deal" : "deals"}`}
            actual={num(listedProducersHit)}
            goal={num(w.producers_needed)}
            hit={listedProducersHit >= w.producers_needed}
            sub={producersShort > 0 ? `${num(producersShort)} more producer${producersShort === 1 ? "" : "s"} needed today` : "Floor covered for today"}
          />
        </div>

        <div>
          <Progress value={apPct} className="h-2" />
          <div className="mt-1.5 flex items-center justify-between text-xs text-muted-foreground">
            <span>Month: {money(m.ap)} of {money(m.ap_should_be)} expected by now{m.ap_pace_pct == null ? "" : ` (${m.ap_pace_pct}% of pace)`}</span>
            <span>{num(m.hires)} of {num(m.hires_should_be)} hires expected by now</span>
          </div>
        </div>

        <div className="rounded-lg border border-primary/25 bg-primary/5 p-3">
          <div className="mb-2 text-xs font-medium text-primary">What it takes every day</div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
            <div>
              <div className="font-semibold">{num(w.producers_needed)} producers</div>
              <div className="text-xs text-muted-foreground">at 1 deal × {money(w.avg_deal)} avg = {money(g.ap_per_day)}</div>
            </div>
            <div>
              <div className="font-semibold">{num(w.interviews_per_day_needed)} interviews</div>
              <div className="text-xs text-muted-foreground">per day for {num(g.hires_per_day)} hires (30-day ratio)</div>
            </div>
            <div>
              <div className="font-semibold">{num(w.apps_per_day_needed)} applicants</div>
              <div className="text-xs text-muted-foreground">per day into the funnel</div>
            </div>
            <div>
              <div className="font-semibold">{num(w.meeting_due)} in the meeting</div>
              <div className="text-xs text-muted-foreground">active hires from the last 45 days</div>
            </div>
          </div>
          <div className="mt-2 text-xs text-muted-foreground">
            {num(w.active_licensed)} active licensed · {num(w.producers_30d)} wrote a deal in 30 days · {num(w.silent_licensed_30d)} licensed and silent. The silent list is the fastest path to {num(w.producers_needed)} producers.
          </div>
        </div>

        {d.producers.length > 0 ? (
          <div>
            <div className="mb-1.5 text-xs font-medium text-muted-foreground">Producers (last 30 days) · today vs the 1-a-day standard</div>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {d.producers.slice(0, 12).map((p) => {
                const hit = p.deals_today >= g.deals_per_producer;
                return (
                  <li key={p.agent_id} className="flex items-center justify-between gap-2 px-3 py-1.5 text-sm">
                    <span className="truncate">{p.name}</span>
                    <span className="flex items-center gap-3 text-xs text-muted-foreground">
                      <span>{num(p.deals_7d)} this week</span>
                      <span>{money(p.ap_mtd)} MTD</span>
                      <Badge variant="outline" className={cn("text-[10px]", hit ? "text-primary border-primary/40" : "text-muted-foreground")}>
                        {hit ? `${num(p.deals_today)} today` : "0 today"}
                      </Badge>
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
