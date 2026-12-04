import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ArrowRight, Clock3, ListChecks, TrendingUp } from "lucide-react";
import type { useOwnerProductionWorklist } from "@/hooks/useOwnerProductionWorklist";
import { HireReturnFilter, ReturnDecisionNote, useHireReturnFilter } from "@/components/dashboard/HireReturnFilter";
import { ContactRow } from "@/components/dashboard/DashboardContactActions";
import { useDashboardContacts } from "@/hooks/useDashboardContacts";
import { ReassignManagerButton } from "@/components/agents/ReassignManagerButton";
import { FirstCommissionEditor } from "@/components/dashboard/FirstCommissionEditor";
import { ProductionFollowUpEditor } from "@/components/dashboard/ProductionFollowUpEditor";
import { QueryState, describeQuery } from "@/components/ui/query-state";
import { getHireIntervention, matchesHireLens, type HireLens, type OwnerProductionWorklist as Worklist } from "@/lib/ownerProductionWorklist";
import { cn } from "@/lib/utils";
import { BUSINESS_TZ, zonedWallTimeToUtc } from "@/lib/calendarTime";
import { shiftDateKey } from "@/lib/businessClock";

const LENSES: ReadonlyArray<readonly [HireLens, string]> = [
  ["all", "Hired"],
  ["field", "In field by Day 1"],
  ["deal", "First deal"],
  ["paid", "First commission"],
  ["regular", "Regular production"],
  ["carryover", "Earlier unresolved"],
];
const SOURCE_NAMES: Record<string, string> = {
  agentcloud_producer: "AgentCloud", discord_external: "Discord", apex_native: "Galaxy", agentlink: "AgentLink",
};
const AGES = [1, 2, 3, 4, 5, 6];

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const displayDate = (day: string) => shortDate.format(new Date(day + "T00:00:00Z"));

function checkpointLabel(day: string, today: string, now: number): string {
  if (day < today) return `Overdue since ${displayDate(day)}`;
  if (day !== today) return `Due ${displayDate(day)}`;
  const end = Date.parse(zonedWallTimeToUtc(shiftDateKey(day, 1), "00:00", BUSINESS_TZ));
  const minutes = Math.max(0, Math.ceil((end - now) / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours}h ${minutes % 60}m left today` : `${minutes}m left today`;
}

function WorkLink({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <Link to={href} className="group inline-flex min-h-11 items-center gap-2 rounded-lg border border-border px-3 text-sm font-semibold text-foreground hover:bg-muted motion-safe:transition-colors">
      {children}<ArrowRight className="size-4 shrink-0 motion-safe:transition-transform motion-safe:group-hover:translate-x-0.5" aria-hidden />
    </Link>
  );
}

export function OwnerProductionWorklist({ query, label, fallback, viewer }: { viewer?: string; query: ReturnType<typeof useOwnerProductionWorklist>; label: string; fallback?: React.ReactNode }) {
  const [lens, setLens] = useState<HireLens>("all");
  const [allHires, setAllHires] = useState(false);
  const [age, setAge] = useState<number | null>(null);
  const data = query.data;
  const [now, setNow] = useState(Date.now);
  const hasCheckpointToday = data?.hires.some((hire) => !hire.inactive_reason &&
    ((!hire.field_day && hire.field_due === data.today) ||
      (hire.field_day && !hire.first_deal && hire.deal_due === data.today))) ?? false;
  useEffect(() => {
    if (!hasCheckpointToday) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 60_000);
    return () => window.clearInterval(timer);
  }, [hasCheckpointToday]);
  const cohort = (data ? data.hires.filter((hire) => matchesHireLens(hire, lens))
    .filter((hire) => age === null || Math.min(hire.hire_age, 6) === age)
    .map((hire) => ({ hire, step: getHireIntervention(hire, data.today, data.production_degraded) })) : [])
    .sort((a, b) => Number(b.step.urgent) - Number(a.step.urgent)
      || Number(!!a.hire.inactive_reason) - Number(!!b.hire.inactive_reason)
      || (a.hire.follow_up_on ?? a.step.checkpoint ?? "9999").localeCompare(b.hire.follow_up_on ?? b.step.checkpoint ?? "9999")
      || a.hire.name.localeCompare(b.hire.name));

  const returnFilter = useHireReturnFilter(viewer, cohort.map(({ hire }) => hire.agent_id));
  const rows = cohort.filter(({ hire }) => returnFilter.includes(hire.agent_id));
  const shown = allHires ? rows : rows.slice(0, 3);
  const declinedView = returnFilter.active && returnFilter.selected === "not_returning";
  const contacts = useDashboardContacts(viewer, shown.filter(({ hire }) => !hire.inactive_reason).map(({ hire }) => hire.agent_id));

  return (
    <section aria-labelledby="new-agents-heading" className="overflow-hidden rounded-2xl border border-border bg-card">
      <header className="flex flex-wrap items-end justify-between gap-2 border-b border-border bg-muted/30 px-4 py-4 sm:px-6">
        <div>
          <h2 id="new-agents-heading" className="flex items-center gap-2 text-xl font-semibold tracking-tight">
            <ListChecks className="size-5 text-primary" aria-hidden /> New agents
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">Day 1 field start · Day 3 first-deal review</p>
        </div>
        <span className="text-sm text-muted-foreground">{label}</span>
      </header>
      <div className="p-4 sm:px-6">
        {!data && query.isError && fallback}
        <QueryState {...describeQuery(query)} asOf={query.dataUpdatedAt} label={fallback ? "production milestones" : "new agents"} onRetry={() => void query.refetch()}>
          {data && (
            <>
              <div role="group" aria-label="Hire milestones" className="grid grid-cols-3 gap-1.5 sm:gap-2 xl:grid-cols-6">
                {LENSES.map(([value, title]) => {
                  const count = data.hires.filter((hire) => matchesHireLens(hire, value)).length;
                  const achieved = count > 0 && value !== "carryover";
                  return <button key={value} type="button" data-earned={achieved} aria-pressed={lens === value}
                    className={cn("galaxy-hire-milestone rounded-lg border p-2 text-left motion-safe:transition-colors sm:p-3",
                      lens === value ? "border-primary/60 bg-primary/10" : "border-border hover:bg-muted/70")}
                    onClick={() => { setLens(value); setAge(null); setAllHires(false); }}>
                    <span className={cn("block text-xl font-semibold tabular-nums", achieved && "text-success")}>{count}</span>
                    <span className="block text-xs font-medium leading-tight text-muted-foreground">{title}</span>
                  </button>;
                })}
              </div>
              <div role="group" aria-label="Days since hire" className="my-2 flex items-center gap-1 overflow-x-auto pb-1">
                {[null, ...AGES].map((day) => (
                  <button key={day ?? "all"} type="button" aria-pressed={age === day}
                    onClick={() => { setAge(day); setAllHires(false); }}
                    className={cn("min-h-11 shrink-0 rounded-lg px-2 text-sm font-medium motion-safe:transition-colors",
                      age === day ? "bg-muted text-foreground" : "text-muted-foreground hover:bg-muted/60")}>
                    {day === null ? "All days" : day === 6 ? "Day 6+" : `Day ${day}`}
                  </button>
                ))}
              </div>
              {viewer && <HireReturnFilter filter={returnFilter} count={rows.length} />}
              {data.production_degraded && lens !== "paid" && (
                <div className="mb-3 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground">
                  <p>Some sources have no recent deal posts. Verify missing deals before following up.</p>
                  {!!data.stale_production_sources?.length && <details className="mt-1">
                    <summary className="w-fit cursor-pointer font-medium text-foreground">See affected sources</summary>
                    <ul className="mt-1 space-y-1">
                      {data.stale_production_sources.map(({ origin, last_posted }) => (
                        <li key={origin}>{SOURCE_NAMES[origin] ?? origin.replaceAll("_", " ")} · {last_posted ? `Last deal ${displayDate(last_posted)}` : "Last deal date unknown"}</li>
                      ))}
                    </ul>
                  </details>}
                </div>
              )}
              {lens === "paid" && !data.has_verified_payouts && (
                <div className="mb-3 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground">
                  <p>The commission ledger has no confirmed payments. Verified carrier statements count toward first commission.</p>
                  {data.hires.some(hire => hire.in_range && hire.first_deal && !hire.paid_day) &&
                    <button type="button" className="min-h-11 font-semibold text-primary hover:underline"
                      onClick={() => { setLens("deal"); returnFilter.setSelected("all"); setAge(null); setAllHires(false); }}>Review first deals</button>}
                </div>
              )}
              {returnFilter.waiting ? null : rows.length === 0 ? <p className="rounded-lg border border-border p-4 text-sm text-muted-foreground">No agents in this view.</p> : (
                <ul className="divide-y divide-border rounded-xl border border-border" aria-label="Hire worklist">
                  {shown.map(({ hire, step }) => (
                    <li key={hire.agent_id} className={cn("grid gap-2 px-3 py-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(0,1fr)] sm:items-center sm:px-4",
                      !declinedView && step.urgent && "border-l-2 border-l-warning bg-warning/5")}>
                      <div className="min-w-0">
                        <p className="break-words font-semibold">{hire.name}</p>
                        <p className="text-sm text-muted-foreground">Day {hire.hire_age} · {hire.manager_name ?? "Manager unassigned"}</p>
                      </div>
                      <div className="text-sm">
                        {returnFilter.active && <ReturnDecisionNote entry={returnFilter.query.data?.[hire.agent_id]} />}
                        {!declinedView && <>
                          <p className="text-xs font-semibold text-muted-foreground">Next step</p>
                          <p className={cn(step.urgent && "font-medium")}>{step.detail}</p>
                        </>}
                        {(hire.first_deal || hire.paid_day) && <p className="mt-0.5 text-xs text-muted-foreground">
                          {[
                            hire.first_deal && `First deal ${displayDate(hire.first_deal)}`,
                            hire.paid_day && `First commission ${displayDate(hire.paid_day)} · ${hire.recorded_paid_day === hire.paid_day ? "Carrier statement" : "Commission ledger"}`,
                          ].filter(Boolean).join(" · ")}
                        </p>}
                        {hire.follow_up_on && (
                          <p className={cn("mt-0.5 break-words text-xs", hire.follow_up_on <= data.today ? "text-warning" : "text-muted-foreground")}>
                            Follow-up {displayDate(hire.follow_up_on)} · {hire.follow_up_note}
                          </p>
                        )}
                        {!declinedView && step.checkpoint && !hire.inactive_reason && (
                          <p className={cn("mt-0.5 flex items-center gap-1.5 text-xs", step.urgent ? "text-warning" : "text-muted-foreground")}>
                            <Clock3 className="size-3.5 shrink-0" aria-hidden />
                            {checkpointLabel(step.checkpoint, data.today, now)}
                          </p>
                        )}
                      </div>
                      <div>
                        {declinedView ? (!hire.inactive_reason && <WorkLink href={`/dashboard/team?person=${encodeURIComponent(hire.agent_id)}`}>View hire</WorkLink>) : !hire.manager_name && !hire.inactive_reason ? (
                          <ReassignManagerButton kind="agent" targetId={hire.agent_id} onReassigned={() => void query.refetch()} />
                        ) : step.href && <WorkLink href={step.href}>{step.action}</WorkLink>}
                        {hire.first_deal && (!hire.paid_day || hire.recorded_paid_day) && <FirstCommissionEditor hire={hire} today={data.today} />}
                        {!hire.inactive_reason && <ProductionFollowUpEditor id={hire.agent_id} name={hire.name} today={data.today}
                          due={hire.follow_up_on} note={hire.follow_up_note} />}
                      </div>
                      {!hire.inactive_reason && viewer && <div className="sm:col-span-3">
                        <ContactRow query={contacts} viewer={viewer} id={hire.agent_id} today={data.today} />
                      </div>}
                    </li>
                  ))}
                </ul>
              )}
              {rows.length > 3 && <button type="button" className="mt-2 min-h-11 text-sm font-semibold text-primary hover:underline"
                aria-expanded={allHires} onClick={() => setAllHires(!allHires)}>
                {allHires ? "Show fewer agents" : `Show all ${rows.length} agents`}
              </button>}
            </>
          )}
        </QueryState>
      </div>
    </section>
  );
}

export function ProducerFollowUp({ data, viewer }: { viewer?: string; data: Worklist | undefined }) {
  const [allProducers, setAllProducers] = useState(false);
  const atRisk = (data?.producers ?? [])
    .filter((producer) => producer.hit_days < 3 || producer.deal_days_recent === 0 || producer.follow_up_on)
    .sort((a, b) => Number(!!b.follow_up_on && b.follow_up_on <= (data?.today ?? "")) - Number(!!a.follow_up_on && a.follow_up_on <= (data?.today ?? "")));
  const shown = allProducers ? atRisk : atRisk.slice(0, 3);
  const contacts = useDashboardContacts(viewer, shown.map((agent) => agent.agent_id));
  if (!data) return null;
  return (
    <section aria-labelledby="producer-follow-up-heading" className="rounded-2xl border border-border bg-card p-4 sm:px-6">
      <h2 id="producer-follow-up-heading" className="flex items-center gap-2 text-lg font-semibold">
        <TrendingUp className="size-5 text-primary" aria-hidden /> Producer follow-up
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">Agents who posted in the past 30 days. Pace uses the last five completed selling days.</p>
      {atRisk.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No recent producers flagged for follow-up.</p> : (
        <ul className="mt-3 divide-y divide-border rounded-xl border border-border">
          {shown.map((agent) => (
            <li key={agent.agent_id} className="grid gap-2 px-3 py-3 sm:grid-cols-2 sm:items-start sm:px-4">
              <div>
                <p className="font-semibold">{agent.name}</p>
                <p className="text-xs text-muted-foreground">
                  {agent.manager_name ?? "Manager unassigned"} · {agent.hit_days}/5 days at goal · Last verified deal {displayDate(agent.last_deal)}
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold text-muted-foreground">Next step</p>
                {agent.follow_up_on && <p className={cn("max-w-sm break-words text-xs", agent.follow_up_on <= data.today ? "text-warning" : "text-muted-foreground")}>
                  Follow-up {displayDate(agent.follow_up_on)} · {agent.follow_up_note}
                </p>}
                <WorkLink href={`/dashboard/team?person=${encodeURIComponent(agent.agent_id)}`}>
                  {data.production_degraded ? "Review recent activity" : agent.deals_today >= data.deals_goal ? "Reinforce the rhythm" : "Coach next production block"}
                </WorkLink>
                <ProductionFollowUpEditor id={agent.agent_id} name={agent.name} today={data.today}
                  due={agent.follow_up_on} note={agent.follow_up_note} />
              </div>
              {viewer && <div className="sm:col-span-2"><ContactRow query={contacts} viewer={viewer} id={agent.agent_id} today={data.today} /></div>}
            </li>
          ))}
        </ul>
      )}
      {atRisk.length > 3 && <button type="button" className="mt-2 min-h-11 text-sm font-semibold text-primary hover:underline"
        aria-expanded={allProducers} onClick={() => setAllProducers(!allProducers)}>
        {allProducers ? "Show fewer producers" : `Show all ${atRisk.length} producers`}
      </button>}
    </section>
  );
}
