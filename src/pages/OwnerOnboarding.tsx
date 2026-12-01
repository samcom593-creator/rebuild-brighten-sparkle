import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { CalendarCheck, ClipboardList, UserRoundPlus } from "lucide-react";
import { useTeamCheckins } from "@/components/team/TeamCheckInPanel";
import { HireFollowUpRoster } from "@/components/dashboard/HireFollowUpRoster";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { ProductionFollowUpEditor } from "@/components/dashboard/ProductionFollowUpEditor";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { PageHeader } from "@/components/ui/page-header";
import { useAuth } from "@/hooks/useAuth";
import { usePageTitle } from "@/hooks/usePageTitle";
import { supabase } from "@/integrations/supabase/client";
import { MGN_CONTRACTING_URL } from "@/lib/contractingLinks";
import { ageDays, dueForOnboarding, groupOnboardingOwners, needsReconciliation, needsRecovery, nextOnboardingAction,
  onboardingStages, phoenixDay, summarizeOnboarding, type OnboardingAgent, type OnboardingDashboard } from "@/lib/ownerOnboarding";
import { formatMoney } from "@/lib/leaderboardBoard";

const primaryLanes = ["Needs attention", "Get licensed", "Get contracted", "First deal"] as const;
const moreLanes = ["Owner check-ins", "Bring back", "Reconcile", "All agents"] as const;
const lanes = [...primaryLanes, ...moreLanes] as const;
type Lane = typeof lanes[number];
const PAGE_SIZE = 12;
const inputClass = "min-h-11 rounded-md border border-input bg-background px-3 text-sm";

export default function OwnerOnboarding() {
  usePageTitle("Master onboarding");
  const { user } = useAuth();
  const [lane, setLane] = useState<Lane>("Needs attention");
  const [owner, setOwner] = useState("");
  const [leg, setLeg] = useState("");
  const [stage, setStage] = useState("");
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const [hireRosterSelection, setHireRosterSelection] = useState<boolean | null>(null);
  const query = useQuery({
    queryKey: ["owner-onboarding-dashboard", user?.id],
    enabled: !!user?.id,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc("owner_onboarding_dashboard").abortSignal(signal);
      if (error) throw error;
      const payload = data as unknown as OnboardingDashboard;
      if (!payload || !Array.isArray(payload.agents) || !Array.isArray(payload.unmatched)) throw new Error("Onboarding data was incomplete.");
      return payload;
    },
  });
  const data = query.data;
  const hireRosterOpen = hireRosterSelection ?? (!data && query.isError);
  const { data: teamDeadlines } = useTeamCheckins(null, !!user?.id);
  const owners = useMemo(() => groupOnboardingOwners(data?.agents ?? []), [data]);
  const ownerRows = owner ? owners.find((item) => item.id === owner)?.rows ?? [] : data?.agents ?? [];
  const legs = [...new Map(ownerRows.flatMap((row) => row.leg_id ? [[row.leg_id, row.leg_name] as const] : [])).entries()]
    .sort((a, b) => (a[1] ?? "").localeCompare(b[1] ?? ""));
  const scope = leg ? ownerRows.filter((row) => row.leg_id === leg) : ownerRows;
  const find = search.trim().toLowerCase();
  const today = data?.today ?? "";
  const currentDay = useBusinessToday();
  const leadsTeam = new Set(owners.filter((group) => group.legs > 0).map((group) => group.id));
  function inLane(agent: OnboardingAgent, selected: Lane) {
    const onboarding = agent.active && !agent.first_posted && !needsRecovery(agent, today);
    if (selected === "Needs attention") return agent.active && dueForOnboarding(agent, today);
    if (selected === "Get licensed") return onboarding && agent.stage === "Licensing";
    if (selected === "Get contracted") return onboarding && !agent.contracted && agent.stage !== "Licensing";
    if (selected === "First deal") return onboarding && agent.contracted;
    if (selected === "Owner check-ins") return agent.active && (agent.leader || leadsTeam.has(agent.id));
    if (selected === "Bring back") return needsRecovery(agent, today);
    return selected !== "Reconcile" || needsReconciliation(agent);
  }
  function selectLane(selected: Lane) {
    setLane(selected);
    setStage("");
    setLimit(PAGE_SIZE);
  }
  const rows = data ? scope.filter((agent) => {
    if (stage && agent.stage !== stage) return false;
    if (find && ![agent.name, agent.manager_name, agent.owner_name, agent.leg_name, agent.ethos_agency]
      .some((value) => value?.toLowerCase().includes(find))) return false;
    return inLane(agent, lane);
  }).map((agent) => ({
    agent,
    action: lane === "Owner check-ins" && (!agent.follow_up_on || agent.follow_up_on > today)
      ? { text: "Review their team production, due commitments and next hire.", priority: 3 }
      : nextOnboardingAction(agent, data.today),
    due: dueForOnboarding(agent, data.today),
  }))
    .sort((a, b) => Number(b.due) - Number(a.due) || a.action.priority - b.action.priority ||
      (a.agent.hire_day ?? a.agent.record_day).localeCompare(b.agent.hire_day ?? b.agent.record_day) || a.agent.name.localeCompare(b.agent.name)) : [];
  const metrics = data ? summarizeOnboarding(scope, data.today) : null;
  const unmatched = !owner && !leg && !stage ? data?.unmatched.filter((row) => !find || row.name.toLowerCase().includes(find)) ?? [] : [];

  function selectOwner(value: string) {
    setOwner(value);
    setLeg("");
    setLimit(PAGE_SIZE);
  }

  return (
    <main className="page-enter mx-auto w-full max-w-7xl space-y-6 px-4 pb-24 sm:px-6">
      <PageHeader title="Master onboarding" subtitle="Review the next action for each agent." accent="emerald" tone="good"
        icon={<ClipboardList className="h-4 w-4" />}
        viewControls={<Button variant="outline" asChild>
          <Link to="/dashboard/team?view=deadlines"><CalendarCheck className="size-4" aria-hidden />
            {teamDeadlines ? `${teamDeadlines.due_count} due · Team deadlines` : "Team deadlines"}
          </Link>
        </Button>}
        primaryAction={<Button type="button" aria-expanded={hireRosterOpen}
          onClick={() => setHireRosterSelection(!hireRosterOpen)}>
          <UserRoundPlus className="size-4" aria-hidden /> Today's hires
        </Button>}
      />
      {hireRosterOpen && (
        <HireFollowUpRoster start={currentDay} end={currentDay} viewer={user?.id} />
      )}
      {query.isPending && <p role="status">Loading onboarding and carrier records…</p>}
      {query.isError && <div className="space-y-2 rounded-lg border p-4"><p role="alert">Detailed onboarding records could not be refreshed.</p><Button variant="outline" onClick={() => void query.refetch()}>Retry</Button></div>}
      {data && metrics && <>
        <section aria-labelledby="onboarding-worklist" className="space-y-3">
          <div className="galaxy-card space-y-3 border p-3 sm:p-4">
            <h2 id="onboarding-worklist" className="text-xl font-semibold">What needs to happen next</h2>
            <div role="group" aria-label="Onboarding steps" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {primaryLanes.map((item) => <button key={item} type="button" aria-pressed={item === lane}
                className="rounded-lg border bg-card px-3 py-2 text-left hover:bg-muted/50 aria-pressed:border-primary aria-pressed:bg-primary/10"
                onClick={() => selectLane(item)}>
                <span className="block text-xl font-semibold tabular-nums">{scope.filter((agent) => inLane(agent, item)).length}</span>
                <span className="block text-sm font-medium">{item}</span>
              </button>)}
            </div>
            <div role="group" aria-label="Other queues" className="flex flex-wrap gap-2">
              {moreLanes.map((item) => <Button key={item} variant={item === lane ? "default" : "outline"} aria-pressed={item === lane}
                onClick={() => selectLane(item)}>{item}</Button>)}
            </div>
            <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
              <Input type="search" aria-label="Search agents or teams" placeholder="Search agents or teams" value={search}
                onChange={(event) => { setSearch(event.target.value); setLimit(PAGE_SIZE); }} />
              <select className={inputClass} aria-label="Filter owner" value={owner} onChange={(event) => selectOwner(event.target.value)}>
                <option value="">All owners</option>
                {owners.map((group) => <option key={group.id} value={group.id}>{group.name}</option>)}
              </select>
              <select className={inputClass} aria-label="Filter leg" value={leg}
                onChange={(event) => { setLeg(event.target.value); setLimit(PAGE_SIZE); }}>
                <option value="">All legs</option>
                {legs.map(([id, name]) => <option key={id} value={id}>{name ?? "Unnamed leg"}</option>)}
              </select>
              <select className={inputClass} aria-label="Filter stage" value={stage}
                onChange={(event) => { setStage(event.target.value); setLimit(PAGE_SIZE); }}>
                <option value="">All stages</option>
                {onboardingStages.map((item) => <option key={item}>{item}</option>)}
              </select>
            </div>
          </div>
          {data.production_degraded && (lane === "Bring back" || lane === "First deal") &&
            <p className="text-sm text-muted-foreground">Some production feeds are stale. Verify the last deal with the carrier.</p>}
          <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border pb-2">
            <h3 className="font-semibold">{lane}</h3>
            <p role="status" className="text-sm text-muted-foreground">{rows.length} {rows.length === 1 ? "agent" : "agents"}</p>
          </div>
          {!rows.length && <p className="rounded-lg border p-4">No agents match these filters.</p>}
          {rows.slice(0, limit).map(({ agent, action, due }) => <AgentRow key={agent.id} agent={agent} data={data} action={action.text} due={due} />)}
          {rows.length > limit && <Button variant="outline" onClick={() => setLimit(limit + PAGE_SIZE)}>Show more agents</Button>}
          {lane === "Reconcile" && unmatched.length > 0 && <details className="rounded-xl border bg-card p-4">
            <summary className="cursor-pointer font-semibold">Source rows without a Galaxy match ({unmatched.length})</summary>
            <p className="mt-2 text-sm text-muted-foreground">Verify the NPN and link the existing agent in Galaxy before creating a second record.</p>
            <ul className="mt-3 divide-y">
              {unmatched.map((row, index) => <li key={`${row.source}-${row.row_no ?? index}-${row.name}`} className="py-2 text-sm">
                {row.name} · {row.source}{row.row_no ? ` row ${row.row_no}` : ""}{row.comp ? ` · Comp ${row.comp}` : ""}
                {row.state ? ` · ${row.source === "MGN" ? `Sent to Ethos: ${row.state}` : row.state}` : ""}
              </li>)}
            </ul>
          </details>}
        </section>
        <details className="rounded-xl border bg-card p-4">
          <summary className="cursor-pointer font-semibold">Onboarding metrics and source dates</summary>
        <section aria-label="Onboarding metrics" className="mt-3 grid grid-cols-2 gap-3 sm:grid-cols-4 xl:grid-cols-7">
          {[
            ["90-day confirmed hires", metrics.hires],
            ["In field by Day 1", `${metrics.fieldOnTime} / ${metrics.hires}`],
            ["First posted deal", `${metrics.firstDeals} / ${metrics.hires}`],
            ["Contracted hires", `${metrics.contracted} / ${metrics.hires}`],
            ["Median days to first deal", metrics.median ?? "—"],
            ["Follow-ups due", metrics.due],
            ["Licensed recovery", metrics.recovery],
          ].map(([label, value]) => <div key={label} className="rounded-xl border bg-card p-4">
            <p className="text-2xl font-semibold tabular-nums">{value}</p><p className="text-sm text-muted-foreground">{label}</p>
          </div>)}
        </section>
        <div className="mt-3 space-y-1 text-sm text-muted-foreground">
          <p>MGN snapshot {phoenixDay(data.mgn_fetched_at) ?? "unavailable"} · Ethos hierarchy {data.ethos_snapshot_on ?? "unavailable"} · Phoenix dates</p>
          {!data.mgn_fetched_at || (ageDays(data.today, data.mgn_fetched_at) ?? 0) >= 2 ? (
            <p role="status" className="font-medium text-foreground">MGN data needs a refresh. Check the workbook before escalating a missing handoff.</p>
          ) : null}
          {data.production_degraded && <p role="status" className="font-medium text-foreground">Some production feeds are stale. Deal counts and recovery candidates need carrier verification.</p>}
        </div>
        </details>
        <details className="rounded-xl border bg-card p-4">
          <summary className="cursor-pointer text-base font-semibold">Owner and leg map</summary>
          <p className="mt-2 text-sm text-muted-foreground">Galaxy reporting lines and identified Ethos heads establish legs. Comp shows the recorded rate. Selecting an owner also scopes the metrics and queues.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {owners.filter((group) => group.legs > 0 || group.rows.some((row) => row.id === group.id && row.leader)).map((group) => {
              const active = group.rows.filter((row) => row.active);
              const producing = active.filter((row) => row.deals_30d > 0).length;
              const pending = active.filter((row) => !row.first_posted && !needsRecovery(row, data.today)).length;
              const thinLegs = new Set(active.filter((row) => row.leg_id && row.deals_30d > 0).map((row) => row.leg_id));
              for (const row of active) if (!row.first_posted && !needsRecovery(row, data.today)) thinLegs.delete(row.leg_id);
              return <button key={group.id} type="button" aria-pressed={owner === group.id}
                onClick={() => selectOwner(owner === group.id ? "" : group.id)}
                className="rounded-lg border p-3 text-left hover:bg-muted/60 aria-pressed:border-primary aria-pressed:bg-primary/10">
                <span className="block font-medium">{group.name}</span>
                <span className="block text-sm text-muted-foreground">{group.legs} {group.legs === 1 ? "active leg" : "active legs"} · {pending} onboarding · {producing} producing</span>
                <span className="block text-sm text-muted-foreground">Comp {group.comp === null ? "unrecorded" : `${group.comp}%`} · {formatMoney(active.reduce((total, row) => total + row.ap_30d, 0))} AP (30d)</span>
                {thinLegs.size > 0 && <span className="block text-sm font-medium">{thinLegs.size} producing {thinLegs.size === 1 ? "leg has" : "legs have"} no active onboarding</span>}
              </button>;
            })}
          </div>
        </details>
        <details className="rounded-xl border bg-card p-4">
          <summary className="cursor-pointer font-semibold">Onboarding operating cadence</summary>
          <nav aria-label="Onboarding workflows" className="mt-3 flex flex-wrap gap-2">
            <Button variant="outline" asChild><Link to="/dashboard/grow">Recruit and invite</Link></Button>
            <Button variant="outline" asChild><Link to="/dashboard/contracting">Contracting review</Link></Button>
            <Button variant="outline" asChild><Link to="/dashboard/team-recovery">Recovery calls</Link></Button>
            <Button variant="outline" asChild><a href={MGN_CONTRACTING_URL} target="_blank" rel="noopener noreferrer">MGN Agent Hub</a></Button>
          </nav>
          <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm">
            <li>Hire day. Verify owner, agent identity, license states and welcome communication. Route licensed hires through the MGN link.</li>
            <li>Day 1. Clear intake and license holds. Schedule the first eligible field block and record verified activity. The checkpoint uses Phoenix weekdays.</li>
            <li>By Day 3. Review field activity and coach the first posted deal. Track the first verified commission and repeat production on Owner Home.</li>
            <li>Recovery. Verify carrier and license standing, determine why the agent stopped, and log a dated return-to-field commitment.</li>
            <li>Growth. Use the owner map to find producing legs with thin onboarding and review their recruiting links and invites in Grow my team.</li>
          </ol>
        </details>
      </>}
    </main>
  );
}

function AgentRow({ agent, data, action, due }: {agent: OnboardingAgent; data: OnboardingDashboard; action: string; due: boolean}) {
  const hireAge = ageDays(data.today, agent.hire_day);
  const contractDay = phoenixDay(agent.contracted_at);
  const contractToDeal = contractDay && agent.first_posted && contractDay <= agent.first_posted
    ? ageDays(agent.first_posted, contractDay) : null;
  return <article className="rounded-xl border bg-card">
    <div className="flex flex-wrap items-start justify-between gap-3 p-4">
      <div className="min-w-0">
      <span className="inline font-semibold">{agent.name}</span>
      <span className="ml-2 rounded-md bg-muted px-2 py-1 text-sm">{agent.stage}</span>
      {due && <span className="ml-2 text-sm font-semibold text-primary">Due</span>}
      <span className="mt-1 block text-sm text-muted-foreground">
        {[agent.owner_name, agent.leg_name && agent.leg_name !== agent.owner_name ? agent.leg_name : null,
          hireAge !== null ? `${hireAge} days since hire` : null, agent.days_to_first !== null ? `First deal in ${agent.days_to_first}d` : null].filter(Boolean).join(" · ")}
      </span>
      <span className="mt-1 block text-sm font-medium">{action}</span>
      {agent.follow_up_on && <span className="mt-1 block text-sm text-muted-foreground">Follow-up {agent.follow_up_on}</span>}
      </div>
      <Button variant="outline" size="sm" className="min-h-11" asChild>
        {agent.active ? <Link to={`/dashboard/team?person=${encodeURIComponent(agent.id)}`}>Open check-in</Link>
          : <Link to="/dashboard/team-recovery?tab=recovery">Open recovery</Link>}
      </Button>
    </div>
    <details>
      <summary className="cursor-pointer border-t px-4 py-2 text-sm text-muted-foreground">Onboarding evidence</summary>
      <div className="space-y-3 p-4 pt-2">
      <dl className="grid gap-3 text-sm sm:grid-cols-2">
        <Fact label="Manager and comp" value={`${agent.manager_name ?? "Unassigned"} · ${agent.comp === null ? "Comp unrecorded" : `${agent.comp}%`}`} />
        <Fact label="License" value={`${agent.license || "Unknown"}${agent.license_step ? ` · ${humanize(agent.license_step)}` : ""}${agent.has_states ? " · States on file" : ""}`} />
        <Fact label="Ethos hierarchy" value={`${agent.ethos_agency ?? "No sub-agency recorded"}${agent.on_ethos ? " · Portal or hierarchy verified" : ""}${agent.hierarchy_conflict || agent.hierarchy_gap ? " · Check reporting line" : ""}`} />
        <Fact label="Intake and handoff" value={`${agent.intake_status ? humanize(agent.intake_status) : "No intake recorded"}${agent.intake_at ? ` · ${phoenixDay(agent.intake_at)}` : ""}${agent.delivery_state ? ` · ${humanize(agent.delivery_state)}` : ""}${agent.delivery_at ? ` ${phoenixDay(agent.delivery_at)}` : ""}`} />
        <Fact label="MGN evidence" value={mgnEvidence(agent, data.mgn_fetched_at)} />
        <Fact label="Carrier evidence" value={[
          agent.contracted_at ? `Contracted ${phoenixDay(agent.contracted_at)}` : agent.contracted ? "Contract evidence on file" : "No confirmed contract",
          agent.contract_sent_at ? `Invite sent ${phoenixDay(agent.contract_sent_at)}` : null,
        ].filter(Boolean).join(" · ")} />
        <Fact label="Team and training" value={[
          agent.slack_joined_at ? "Slack joined" : "Slack join unrecorded",
          agent.training_complete ? "Training complete" : "Training completion unrecorded",
          agent.lead_grant_at ? "Starter leads granted" : null,
          agent.onboarding_completed_at ? "Checklist completed" : null,
        ].filter(Boolean).join(" · ")} />
        <Fact label="Field, deal and pay" value={[
          agent.field_day ? `Field ${agent.field_day}` : agent.field_due ? `Field due ${agent.field_due}` : null,
          agent.hire_first_deal ? `First since hire ${agent.hire_first_deal}` : agent.first_posted ? `First observed ${agent.first_posted}` : "No observed deal",
          contractToDeal !== null ? `${contractToDeal}d from contract to first observed deal` : null,
          agent.last_posted ? `Latest ${agent.last_posted}` : null,
          agent.paid_day ? `First pay ${agent.paid_day}` : null,
        ].filter(Boolean).join(" · ")} />
        <Fact label="Production in 30 days" value={`${agent.deals_30d} posted · ${formatMoney(agent.ap_30d)} AP`} />
        <Fact label="Follow-up" value={agent.follow_up_on ? `${agent.follow_up_on} · ${agent.follow_up_note}` : "No date set"} />
      </dl>
      {agent.carriers.length > 0 && <details className="text-sm">
        <summary className="cursor-pointer font-medium">Carrier records ({agent.carriers.length})</summary>
        <ul className="mt-2 space-y-1 text-muted-foreground">{agent.carriers.map((carrier, index) => <li key={`${carrier.name}-${index}`}>
          {carrier.name} · {humanize(carrier.status)}{carrier.sent_at ? ` · Sent ${phoenixDay(carrier.sent_at)}` : ""}
          {carrier.completed_at ? ` · Completed ${phoenixDay(carrier.completed_at)}` : ""}
        </li>)}</ul>
      </details>}
      <details className="text-sm">
        <summary className="cursor-pointer font-medium">Email and SMS history ({agent.communications.length})</summary>
        <p className="mt-2 text-muted-foreground">Latest captured onboarding and contracting events, including manual contact records.</p>
        <ul className="mt-2 space-y-1 text-muted-foreground">{agent.communications.map((event, index) => <li key={`${event.kind}-${event.at}-${index}`}>
          {phoenixDay(event.at) ?? "Date unavailable"} · {event.channel} · {humanize(event.kind)} · {event.status}{event.note ? ` · ${event.note}` : ""}
        </li>)}</ul>
      </details>
      <OnboardingContactEditor agent={agent} />
      <div className="flex flex-wrap items-start gap-x-5 gap-y-2">
        <Button asChild variant="outline"><Link to={`/dashboard/team?person=${encodeURIComponent(agent.id)}`}>Open agent record</Link></Button>
        {agent.review_reason && <p className="text-sm text-muted-foreground">Intake review: {humanize(agent.review_reason)}</p>}
        {agent.can_follow_up && <ProductionFollowUpEditor id={agent.id} name={agent.name} today={data.today} due={agent.follow_up_on} note={agent.follow_up_note} />}
      </div>
      </div>
    </details>
  </article>;
}

function Fact({ label, value }: {label: string; value: string}) {
  return <div><dt className="font-medium">{label}</dt><dd className="text-muted-foreground">{value}</dd></div>;
}

function humanize(value: string | null) {
  return value?.replace(/[_-]/g, " ") ?? "Unknown";
}

function mgnEvidence(agent: OnboardingAgent, snapshot: string | null) {
  if (!snapshot) return "Snapshot unavailable";
  if (!agent.mgn_match) return agent.mgn_updates ? `Update Agent rows: ${agent.mgn_updates}. No matching New Agents row.` : "No NPN match";
  return [
    `${agent.mgn_rows} matched ${agent.mgn_rows === 1 ? "row" : "rows"}`,
    agent.mgn_conflict ? "Conflicting rows" : agent.mgn_sent ? "Sent to Ethos" : agent.mgn_unknown ? "Send status needs review" : "No send flag",
    agent.mgn_comp ? `Comp ${agent.mgn_comp}` : null,
    agent.mgn_upline_differs ? "Upline differs from Galaxy" : null,
    agent.mgn_comp_differs ? "Comp differs from Galaxy" : null,
    agent.mgn_updates ? `${agent.mgn_updates} update requests` : null,
  ].filter(Boolean).join(" · ");
}

function OnboardingContactEditor({ agent }: {agent: OnboardingAgent}) {
  const client = useQueryClient();
  const [note, setNote] = useState("");
  const [channel, setChannel] = useState("Phone");
  const [outcome, setOutcome] = useState("Reached");
  const [eventId, setEventId] = useState(() => crypto.randomUUID());
  const record = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("owner_log_onboarding_contact", {
        p_event_id: eventId, p_agent_id: agent.id, p_note: note, p_channel: channel, p_outcome: outcome,
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      setEventId(crypto.randomUUID());
      setNote("");
      await client.invalidateQueries({ queryKey: ["owner-onboarding-dashboard"] });
    },
  });

  return <details className="rounded-lg border p-3 text-sm">
    <summary className="cursor-pointer font-medium">Log contact</summary>
    <form className="mt-3 space-y-2" onSubmit={(event) => { event.preventDefault(); record.mutate(); }}>
      <div className="flex flex-wrap gap-2">
        <select className={inputClass} aria-label="Contact channel" value={channel} onChange={(event) => setChannel(event.target.value)}>
          {["Phone", "SMS", "Email", "Other"].map((item) => <option key={item}>{item}</option>)}
        </select>
        <select className={inputClass} aria-label="Contact outcome" value={outcome} onChange={(event) => setOutcome(event.target.value)}>
          {["Reached", "Sent", "No reply", "Bad contact", "Declined"].map((item) => <option key={item}>{item}</option>)}
        </select>
      </div>
      <Textarea value={note} aria-label="Contact note" maxLength={500} required
        onChange={(event) => { record.reset(); setNote(event.target.value); }} placeholder="Record what happened and any commitment" />
      {record.isError && <p role="alert" className="text-destructive">Contact could not be saved.</p>}
      {record.isSuccess && <p role="status">Contact recorded.</p>}
      <Button type="submit" disabled={record.isPending || !note.trim()}>Save contact</Button>
    </form>
  </details>;
}
