import { Link } from "react-router-dom";
import { ArrowRight, Crosshair } from "lucide-react";
import { useAgentMomentum } from "@/hooks/useAgentMomentum";
import type { LeadsWaiting } from "@/lib/myLeads";
import { dailyGap, nextPlay } from "@/lib/productionCoach";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0 });

export function AgentDayPlan({ waiting, pos, refresh, refreshing }: { waiting: LeadsWaiting; pos: number; refresh?: () => void; refreshing?: boolean }) {
  const feed = useAgentMomentum();
  const d = feed.data;
  const gap = feed.isError ? null : dailyGap(d);
  const play = nextPlay(waiting, gap?.reviewsLeft ?? null);
  return (
    <section aria-label="Today's production plan" className="relative isolate overflow-hidden rounded-2xl border border-red-500/40 bg-card dark:bg-zinc-950 border-t-4 border-t-red-600 p-5 text-foreground shadow-lg sm:p-6">
      <div aria-hidden className="pointer-events-none absolute -right-12 -top-20 -z-10 size-72 rounded-full border-[36px] border-red-500/10" />
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold uppercase tracking-[.16em]">
        <span className="inline-flex items-center gap-2 text-red-800 dark:text-red-200"><Crosshair className="size-4" aria-hidden />Hold the standard</span>
        <span className="inline-flex flex-wrap items-center gap-2 tabular-nums">{waiting.toCall} ready · {waiting.callbacks} due
          {refresh && <button type="button" className="min-h-11 px-1 text-xs font-semibold tracking-normal text-foreground/90 underline" disabled={refreshing || feed.isFetching}
            onClick={() => { refresh(); void feed.refetch(); }}>{refreshing || feed.isFetching ? "Updating…" : "Refresh plan"}</button>}
        </span>
      </div>
      <div className="mt-4 grid items-center gap-5 md:grid-cols-2">
        <div>
          <h2 className="text-2xl font-black uppercase leading-tight tracking-tight">{play.title}</h2>
          <p className="mt-1 text-sm text-foreground/90">{play.why}</p>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            <Link className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-red-700 px-4 text-sm font-bold !text-white hover:bg-red-800 focus-visible:outline focus-visible:outline-2" to={play.to}>
              {play.label}<ArrowRight className="size-4" aria-hidden />
            </Link>
            {pos > 0 && play.to === "/dashboard/my-leads" && <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-foreground underline underline-offset-4" to="/dashboard/my-leads?category=pos">{pos} POS ready</Link>}
            {play.to !== "/dashboard/my-leads" && <Link className="inline-flex min-h-11 items-center text-sm font-semibold text-foreground underline" to="/dashboard/my-leads">Check my leads</Link>}
          </div>
        </div>
        {gap && d && d.ap_today <= 0 && d.deals_today === 0 ? <div className="rounded-xl border border-border bg-muted/60 dark:border-white/15 dark:bg-black/30 p-4 tabular-nums">
          {/* Nothing posted yet today: state the target as a goal, never "$0 / $X" with an empty bar (Sam 2026-12-18). */}
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground dark:text-zinc-300">Today's target</p>
          <p className="mt-1 break-words text-2xl font-black">{money.format(d.ap_target)} <span className="text-sm text-muted-foreground dark:text-zinc-300">· {gap.deals} {gap.deals === 1 ? "deal" : "deals"}</span></p>
          <p className="mt-2 text-sm font-semibold text-red-800 dark:text-amber-200">Your first deal today starts the count.</p>
        </div> : gap && d ? <div className="rounded-xl border border-border bg-muted/60 dark:border-white/15 dark:bg-black/30 p-4 tabular-nums">
          <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground dark:text-zinc-300">Today · posted premium</p>
          <p className="mt-1 break-words text-2xl font-black">{money.format(d.ap_today)} <span className="text-sm text-muted-foreground dark:text-zinc-300">/ {money.format(d.ap_target)}</span></p>
          <div className="my-3 h-2 overflow-hidden rounded-full bg-foreground/15" aria-hidden>
            <div className="h-full rounded-full bg-red-600 dark:bg-amber-300 motion-safe:transition-[width] motion-safe:duration-150" style={{ width: gap.pct + "%" }} />
          </div>
          <p className="text-sm font-semibold text-red-800 dark:text-amber-200">{gap.premium ? money.format(gap.premium) + " to target" : "Premium target hit"} · {gap.dealsLeft ? gap.dealsLeft + (gap.dealsLeft === 1 ? " deal" : " deals") + " to go" : "Deal target hit"}</p>
          <p className="mt-1 text-xs text-muted-foreground dark:text-zinc-300">{d.deals_today} / {gap.deals} deals · Higher of personal and agency goals</p>
        </div> : <p role="status" className="text-sm text-foreground/90">{feed.isPending ? "Checking today’s goals…" : <>Goals unavailable. <button type="button" className="underline" onClick={() => void feed.refetch()}>Retry goals</button></>}</p>}
      </div>
    </section>
  );
}
