import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { looseSupabase } from "@/lib/looseSupabase";
import { DIALER, DIALER_LABEL } from "@/lib/dialerBrand";

interface SourceRow {
  evidence: "readymode" | "assigned" | "inventory" | "ambiguous" | "unknown";
  category: string | null;
  campaign: string | null;
  batch: string | null;
  calls: number;
  presentations: number;
  sales: number;
}

interface SourceReport {
  calls: number;
  native?: number;
  assigned: number;
  inventory: number;
  ambiguous: number;
  unknown: number;
  unresolved_presentations: number;
  presentation_links: number;
  presentation_transcripts: number;
  presentation_grades?: number;
  campaigns?: { campaign: string; calls: number; presentations: number; sales: number; presentation_sales: number }[];
  coaching?: { call_started_at: string; score: number; stage_reached: string; coaching_notes: string; strengths: string[]; improvements: string[] }[];
  breakdown: SourceRow[];
  identity_review: { login: string | null; calls: number; presentations: number }[];
}

const labels: Record<SourceRow["evidence"], string> = {
  readymode: DIALER_LABEL.export,
  assigned: "Galaxy assignment",
  inventory: "Inventory match",
  ambiguous: "Conflicting matches",
  unknown: "Source unavailable",
};

/**
 * leader: admin, manager or call-access grant. An agent's own view (not team, not leader) shows only their campaign
 * results and reviewed calls, with no zero counts and none of the data-plumbing diagnostics (Sam 2026-12-18).
 */
export function TrainingCallSources({ days, team, userId, leader = false }: { days: number; team: boolean; userId: string | undefined; leader?: boolean }) {
  const report = useQuery({
    queryKey: ["training-call-sources", userId, days, team],
    enabled: Boolean(userId),
    staleTime: 5 * 60_000,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<SourceReport>("readymode_training_sources", { p_days: days, p_team: team });
      if (error || !data) throw error ?? new Error("Missing lead source report");
      return data;
    },
  });
  const stats = report.data;
  const campaigns = stats?.campaigns ?? [];
  const largestCampaign = Math.max(1, ...campaigns.map((campaign) => campaign.calls));
  const positiveOnly = !team && !leader;
  const title = positiveOnly ? "Your calls by campaign" : "Lead sources and call data gaps";
  if (positiveOnly && stats && (stats.calls === 0 || (campaigns.length === 0 && !stats.coaching?.length))) return null;

  return (
    <section className="space-y-3 rounded-lg border p-3 text-sm" aria-label={title}>
      <h3 className="font-semibold">{title}</h3>
      {report.isPending && <p role="status" className="text-muted-foreground">{positiveOnly ? "Loading your calls…" : "Loading lead source evidence…"}</p>}
      {report.isError && (
        <div className="flex items-center gap-2">
          <p role="alert">{positiveOnly ? "Your calls by campaign could not be loaded." : "Lead source evidence could not be loaded."}</p>
          <Button size="sm" variant="outline" onClick={() => void report.refetch()}>Retry</Button>
        </div>
      )}
      {stats && stats.calls === 0 && <p className="text-muted-foreground">No call records in this period.</p>}
      {stats && stats.calls > 0 && (
        <>
          {campaigns.length > 0 && (
            <div className="space-y-2">
              <h4 className="font-semibold">{DIALER_LABEL.campaigns}</h4>
              <div className="grid gap-2 sm:grid-cols-2">
                {campaigns.map((campaign) => {
                  const presentationRate = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 })
                    .format(campaign.presentations / campaign.calls);
                  const closeRate = campaign.presentations ? new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 })
                    .format(campaign.presentation_sales / campaign.presentations) : "—";
                  return (
                    <section key={campaign.campaign} className="rounded-lg bg-muted/40 p-3">
                      <div className="flex flex-wrap justify-between gap-1">
                        <h5 className="font-medium">{campaign.campaign}</h5>
                        <span className="tabular-nums text-muted-foreground">{campaign.calls.toLocaleString()} calls</span>
                      </div>
                      <div className="my-2 h-1.5 rounded-full bg-muted" aria-hidden="true">
                        <div className="h-full rounded-full bg-cyan-500" style={{ width: `${100 * campaign.calls / largestCampaign}%` }} />
                      </div>
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
                        {(campaign.presentations > 0 || !positiveOnly) && <span>{campaign.presentations} presentations · {presentationRate} of calls</span>}
                        {(campaign.presentation_sales > 0 || !positiveOnly) && <span>{closeRate} presentation close ({campaign.presentation_sales}/{campaign.presentations})</span>}
                        {(campaign.sales > 0 || !positiveOnly) && <span>{campaign.sales} total sale results</span>}
                      </div>
                    </section>
                  );
                })}
              </div>
              <p className="text-xs text-muted-foreground">Campaign and lead file come from the {DIALER}&apos;s call log export. Sale results are the results logged on the {DIALER}.</p>
            </div>
          )}
          {!positiveOnly && <p className="text-muted-foreground">
            {(stats.native ?? 0).toLocaleString()} from the {DIALER} export · {stats.assigned.toLocaleString()} with a Galaxy assignment · {stats.inventory.toLocaleString()} matched the imported inventory · {stats.ambiguous.toLocaleString()} conflicting · {stats.unknown.toLocaleString()} with source unavailable
          </p>}
          {!positiveOnly && <p className="text-muted-foreground">
            {stats.unresolved_presentations} presentations labeled Not Available · {stats.presentation_links} with a vendor recording link · {stats.presentation_transcripts} with transcript evidence in Galaxy · {stats.presentation_grades ?? 0} graded
          </p>}
          {!!stats.coaching?.length && (
            <div className="space-y-2">
              <h4 className="font-semibold">Reviewed presentations</h4>
              {stats.coaching.map((review) => (
                <div key={review.call_started_at + review.coaching_notes} className="rounded-lg border p-3">
                  <p className="flex flex-wrap gap-x-2 font-medium">
                    <span>{new Date(review.call_started_at).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "America/Phoenix" })}</span>
                    <span>{review.score}/100</span>
                    <span className="capitalize text-muted-foreground">{review.stage_reached.replaceAll("_", " ")}</span>
                  </p>
                  <p className="mt-1 text-muted-foreground">{review.coaching_notes}</p>
                  {review.improvements.length > 0 && <ul className="mt-2 list-disc space-y-1 pl-5 text-xs">{review.improvements.map((item) => <li key={item}>{item}</li>)}</ul>}
                </div>
              ))}
            </div>
          )}
          {!positiveOnly && <details>
            <summary className="cursor-pointer font-medium">Campaign, batch and lead category</summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-muted-foreground">
                  <tr><th>Evidence</th><th>Category</th><th>Campaign / batch</th><th className="text-right">Calls</th><th className="text-right">Presentations</th><th className="text-right">Sales</th></tr>
                </thead>
                <tbody>{stats.breakdown.map((row) => (
                  <tr className="border-t" key={JSON.stringify([row.evidence, row.category, row.campaign, row.batch])}>
                    <td className="py-1">{labels[row.evidence]}</td><td className="capitalize">{row.category ?? "—"}</td>
                    <td>{[row.campaign, row.batch].filter(Boolean).join(" / ") || "—"}</td>
                    <td className="text-right tabular-nums">{row.calls.toLocaleString()}</td>
                    <td className="text-right tabular-nums">{row.presentations.toLocaleString()}</td>
                    <td className="text-right tabular-nums">{row.sales.toLocaleString()}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Inventory matches use the same phone and full name. Use the vendor call export to verify the historical batch before attributing purchase ROI.</p>
          </details>}
          {team && stats.identity_review.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium">{DIALER_LABEL.unlinkedLogins}</summary>
              <ul className="mt-2 space-y-1">
                {stats.identity_review.map((row) => (
                  <li key={row.login ?? "missing-login"}>
                    {row.login === "manager" ? "Manager (shared login)" : row.login ?? "No login supplied"} · {row.calls.toLocaleString()} calls · {row.presentations.toLocaleString()} presentations
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

interface AssignmentCoverageRow {
  category: string;
  eligible: number;
  revealed: number;
  app_opened: number;
  provider_attempt: number;
  outcome_logged: number;
  ready_without_activity: number;
  no_activity_in_period: number;
}

interface AssignmentCoverageReport {
  categories: AssignmentCoverageRow[];
  agents: { user_id: string; name: string | null; categories: AssignmentCoverageRow[] }[];
}

const coverageColumns = [
  ["eligible", "Eligible assigned"],
  ["revealed", "Number revealed"],
  ["app_opened", "Call app opened"],
  ["provider_attempt", DIALER_LABEL.attempt],
  ["outcome_logged", "Result logged"],
  ["no_activity_in_period", "No activity logged"],
  ["ready_without_activity", "Ready with no activity"],
] as const;

function CoverageChart({ rows }: { rows: AssignmentCoverageRow[] }) {
  const totals = rows.reduce((total, row) => ({
    eligible: total.eligible + row.eligible,
    ready: total.ready + row.ready_without_activity,
    noActivity: total.noActivity + row.no_activity_in_period,
  }), { eligible: 0, ready: 0, noActivity: 0 });
  return (
    <>
      <dl className="grid grid-cols-3 gap-2">
        {([
          ["Eligible assigned", totals.eligible],
          ["No activity logged", totals.noActivity],
          ["Ready now with no activity", totals.ready],
        ] as const).map(([label, value]) => (
          <div key={label} className="rounded-lg bg-muted/45 p-2.5 sm:p-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">{value.toLocaleString()}</dd>
          </div>
        ))}
      </dl>
      <div className="grid gap-3 py-2 sm:grid-cols-2" aria-label="Recorded activity by lead category">
        {[...rows].sort((a, b) => b.no_activity_in_period - a.no_activity_in_period).map((row) => {
          const recorded = row.eligible - row.no_activity_in_period;
          const share = row.eligible ? Math.round(100 * recorded / row.eligible) : 0;
          return (
            <div key={row.category}>
              <p className="flex flex-wrap justify-between gap-x-1 text-xs">
                <span className="font-medium capitalize">{row.category}</span>
                <span className="text-muted-foreground">{share}% with recorded activity · {recorded.toLocaleString()}/{row.eligible.toLocaleString()}</span>
              </p>
              <div className="mt-1.5 h-2 rounded-full bg-muted" aria-hidden="true">
                <div className="h-full rounded-full bg-cyan-500" style={{ width: `${share}%` }} />
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

/**
 * An agent's own view shows leads worked and leads ready to call, never unworked counts or 0% bars (Sam 2026-12-18).
 * The ready tile is ready_without_activity: ready leads with nothing logged this period, so its label says "fresh".
 */
function AgentCoverage({ rows }: { rows: AssignmentCoverageRow[] }) {
  const worked = rows.reduce((total, row) => total + row.eligible - row.no_activity_in_period, 0);
  const ready = rows.reduce((total, row) => total + row.ready_without_activity, 0);
  const tiles = ([["Leads worked this period", worked], ["Fresh leads ready to call", ready]] as const).filter(([, value]) => value > 0);
  return (
    <>
      {tiles.length > 0 && (
        <dl className="grid grid-cols-2 gap-2">
          {tiles.map(([label, value]) => (
            <div key={label} className="rounded-lg bg-muted/45 p-2.5 sm:p-3">
              <dt className="text-xs text-muted-foreground">{label}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums sm:text-2xl">{value.toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      )}
      <Link className="inline-block text-sm font-medium text-primary underline" to="/dashboard/my-leads">{ready > 0 ? "Work ready leads in My Leads" : "Open My Leads"}</Link>
      <p className="text-xs text-muted-foreground">A lead counts as worked when Galaxy sees a call app launch, an outbound {DIALER} call or a logged result in this period. Fresh leads ready to call are in their calling hours, still need a call, have no future callback and you have not worked them yet this period.</p>
    </>
  );
}

export function TrainingAssignmentCoverage({ days, team, userId, leader = false }: { days: number; team: boolean; userId?: string; leader?: boolean }) {
  const [agentId, setAgentId] = useState("");
  const coverage = useQuery({
    queryKey: ["training-assignment-coverage", userId, days, team],
    enabled: Boolean(userId),
    staleTime: 60_000,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<AssignmentCoverageReport>("training_assignment_coverage", { p_days: days, p_team: team });
      if (error || !data) throw error ?? new Error("Missing assignment coverage");
      return data;
    },
  });
  const report = coverage.data;
  const agent = team ? report?.agents.find((row) => row.user_id === agentId) : undefined;
  const rows = agent?.categories ?? report?.categories;
  const positiveOnly = !team && !leader;
  const title = positiveOnly ? "Your assigned leads" : "Assigned lead coverage";

  return (
    <section className="space-y-2 rounded-lg border p-3 text-sm" aria-label={title}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">{title}</h3>
        {team && !!report?.agents.length && (
          <label className="flex items-center gap-2 text-muted-foreground">
            Agent
            <select className="max-w-52 rounded-md border bg-background px-2 py-1 text-foreground"
              value={agent?.user_id ?? ""} onChange={(event) => setAgentId(event.target.value)}>
              <option value="">All agents</option>
              {report.agents.map((row) => <option key={row.user_id} value={row.user_id}>{row.name ?? "Agent name unavailable"}</option>)}
            </select>
          </label>
        )}
      </div>
      {coverage.isPending && <p role="status" className="text-muted-foreground">Loading assigned leads…</p>}
      {coverage.isError && (
        <div className="flex items-center gap-2">
          <p role="alert">Assigned lead coverage could not be loaded.</p>
          <Button size="sm" variant="outline" onClick={() => void coverage.refetch()}>Retry</Button>
        </div>
      )}
      {rows?.length === 0 && <p className="text-muted-foreground">No eligible leads are currently assigned.</p>}
      {!!rows?.length && positiveOnly && <AgentCoverage rows={rows} />}
      {!!rows?.length && !positiveOnly && (
        <>
          <CoverageChart rows={rows} />
          {!team && rows.some((row) => row.ready_without_activity > 0) && (
            <Link className="inline-block text-sm font-medium text-primary underline" to="/dashboard/my-leads">Work ready leads in My Leads</Link>
          )}
          <details className="rounded-lg border p-2.5">
            <summary className="cursor-pointer font-medium">Assignment evidence by category</summary>
            <div className="mt-2 overflow-x-auto">
            <table className="w-full text-left">
              <thead className="text-muted-foreground"><tr>
                <th scope="col">Category</th>
                {coverageColumns.map(([key, label]) => <th key={key} scope="col" className="px-2 text-right">{label}</th>)}
              </tr></thead>
              <tbody>{rows.map((row) => (
                <tr key={row.category} className="border-t">
                  <th scope="row" className="py-1.5 font-medium capitalize">{row.category}</th>
                  {coverageColumns.map(([key]) => <td key={key} className="px-2 text-right tabular-nums">{row[key].toLocaleString()}</td>)}
                </tr>
              ))}</tbody>
            </table>
            </div>
          </details>
          <p className="text-xs text-muted-foreground">Activity is measured during the selected period for current assignments. A lead is ready during its calling hours when it still needs a call and has no future callback. No activity logged means Galaxy found no app launch, matching outbound {DIALER} call or logged result.</p>
        </>
      )}
    </section>
  );
}

interface LeadCallEvidenceRow {
  category: string;
  revealed_leads: number;
  opened_leads: number;
  matched_leads: number;
}

export function TrainingLeadCallEvidence({ days, team, userId }: { days: number; team: boolean; userId?: string }) {
  const evidence = useQuery({
    queryKey: ["training-lead-call-evidence", userId, days, team],
    enabled: Boolean(userId),
    staleTime: 5 * 60_000,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<LeadCallEvidenceRow[]>("lead_call_evidence_audit", { p_days: days, p_team: team });
      if (error || !data) throw error ?? new Error("Missing lead call evidence");
      return data;
    },
  });
  return (
    <section className="space-y-2 rounded-lg border p-3 text-sm" aria-label="My Leads call evidence">
      <h3 className="font-semibold">My Leads call evidence</h3>
      {evidence.isPending && <p role="status" className="text-muted-foreground">Loading lead activity…</p>}
      {evidence.isError && <p role="alert" className="text-muted-foreground">Lead activity could not be loaded.</p>}
      {evidence.data?.length === 0 && <p className="text-muted-foreground">No number reveals recorded in this period.</p>}
      {!!evidence.data?.length && (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="text-muted-foreground"><tr>
              <th>Category</th><th className="text-right">Number revealed</th>
              <th className="text-right">Call app opened</th><th className="text-right">{DIALER_LABEL.callMatched}</th>
            </tr></thead>
            <tbody>{evidence.data.map((row) => (
              <tr key={row.category} className="border-t">
                <th scope="row" className="py-1.5 font-medium capitalize">{row.category}</th>
                <td className="text-right tabular-nums">{row.revealed_leads.toLocaleString()}</td>
                <td className="text-right tabular-nums">{row.opened_leads.toLocaleString()}</td>
                <td className="text-right tabular-nums">{row.matched_leads.toLocaleString()}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Counts are per agent and lead. Google Voice and phone-app calls need their own provider log for verification.</p>
    </section>
  );
}
