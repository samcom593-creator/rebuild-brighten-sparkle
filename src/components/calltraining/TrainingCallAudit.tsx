import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useAuth } from "@/hooks/useAuth";
import { useCanViewSoldCalls } from "@/hooks/useSoldCallKeys";
import { looseSupabase } from "@/lib/looseSupabase";
import { TrainingAssignmentCoverage, TrainingCallSources, TrainingLeadCallEvidence } from "@/components/calltraining/TrainingCallSources";
import { TrainingScorecard, type ScorecardBenchmark, type ScorecardRow } from "@/components/calltraining/TrainingScorecard";
import { dispositionLabel } from "@/lib/readymodeDispositions";
import { DIALER, DIALER_LABEL, SUPPORT_DESK_PATH } from "@/lib/dialerBrand";

interface AuditRow extends ScorecardRow {
  unique_numbers: number;
  missing_phone: number;
  numeric_durations: number;
  avg_recorded_seconds: number | null;
  avg_presentation_seconds: number | null;
}

interface AuditReport {
  from_day: string;
  through_day: string;
  last_import_at: string | null;
  benchmark: ScorecardBenchmark | null;
  rows: AuditRow[];
}

const count = (n: number) => n.toLocaleString("en-US");
const dateLabel = (day: string) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const length = (seconds: number | null) =>
  seconds === null ? "—" : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
const closeRate = (row: AuditRow) =>
  row.close_pct === null ? "—" : `${row.close_pct}% (${row.presentation_sales}/${row.presentations})`;

async function getAudit(days: number, team: boolean) {
  const { data, error } = await looseSupabase.rpc<AuditReport>("readymode_training_audit", { p_days: days, p_team: team });
  if (error) throw error;
  if (!data) throw new Error("Missing call audit");
  return data;
}

/**
 * The daily records under an agent's own scorecard. A leader keeps the full disposition table and the phone-data
 * diagnostic. An agent sees only what they did: no results table (that is where Not Available, Do Not Call and Gave
 * up live), no data-gap clause, zero cells left blank, and a Presentations or Sales column only once it has one
 * (Sam 2026-12-18).
 */
function PersonalAudit({ row, leader }: { row: AuditRow; leader: boolean }) {
  const days = row.days ?? [];
  const cell = (n: number) => (leader || n > 0 ? count(n) : "");
  const showPresentations = leader || days.some((day) => day.presentations > 0);
  const showSales = leader || days.some((day) => day.sales > 0);
  const summary = leader
    ? [
        `${row.active_days} dialing days`,
        `${count(row.unique_numbers)} unique numbers`,
        `Average call length ${length(row.avg_recorded_seconds)} across ${count(row.numeric_durations)} timed calls`,
        `Average presentation ${length(row.avg_presentation_seconds)}`,
        ...(row.missing_phone > 0 ? [`Phone data unavailable for ${count(row.missing_phone)} calls`] : []),
      ]
    : [
        ...(row.active_days > 0 ? [`${row.active_days} dialing day${row.active_days === 1 ? "" : "s"}`] : []),
        ...(row.unique_numbers > 0 ? [`${count(row.unique_numbers)} unique numbers`] : []),
        ...(row.avg_recorded_seconds !== null && row.numeric_durations > 0
          ? [`Average call length ${length(row.avg_recorded_seconds)} across ${count(row.numeric_durations)} timed calls`] : []),
        ...(row.avg_presentation_seconds !== null ? [`Average presentation ${length(row.avg_presentation_seconds)}`] : []),
      ];
  if (!leader && days.length === 0 && summary.length === 0) return null;
  return (
    <div className="space-y-4">
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">{leader ? "Call results and daily records" : "Your dialing days"}</summary>
        {summary.length > 0 && <p className="mt-2 text-xs text-muted-foreground">{summary.join(" · ")}</p>}
        <div className="mt-2 overflow-x-auto">
          {leader && (
            <table className="mb-4 w-full text-left text-sm">
              <caption className="py-2 text-left font-medium">{DIALER_LABEL.results}</caption>
              <thead className="text-muted-foreground"><tr><th>Result</th><th className="text-right">Calls</th><th className="text-right">Presentations</th></tr></thead>
              <tbody>
                {row.results?.map((result) => (
                  <tr key={result.result} className="border-t"><td className="py-1">{dispositionLabel(result.result)}</td><td className="text-right">{count(result.calls)}</td><td className="text-right">{count(result.presentations)}</td></tr>
                ))}
              </tbody>
            </table>
          )}
          {days.length > 0 && (
            <table className="w-full text-left text-sm">
              <caption className="py-2 text-left font-medium">Dialing days</caption>
              <thead className="text-muted-foreground">
                <tr>
                  <th>Date</th><th className="text-right">Calls</th><th className="text-right">Unique numbers</th>
                  {showPresentations && <th className="text-right">Presentations</th>}
                  {showSales && <th className="text-right">Sales</th>}
                </tr>
              </thead>
              <tbody>
                {days.map((day) => (
                  <tr key={day.day} className="border-t">
                    <td className="whitespace-nowrap py-1">{dateLabel(day.day)}</td>
                    <td className="text-right">{cell(day.calls)}</td>
                    <td className="text-right">{cell(day.unique_numbers)}</td>
                    {showPresentations && <td className="text-right">{cell(day.presentations)}</td>}
                    {showSales && <td className="text-right">{cell(day.sales)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </details>
    </div>
  );
}

function TeamAudit({ rows }: { rows: AuditRow[] }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-left text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className="pr-3">Agent</th>
            {["Days", "Calls", "Calls/day", "Unique/day", "Presentations", "Presentations/day", "Sales", "Closed on presentation", "Timing gaps"].map((label) => (
              <th key={label} className="px-2 py-2 text-right">{label}</th>
            ))}
          </tr>
        </thead>
        <tbody className="tabular-nums">
          {rows.map((r) => (
            <tr key={r.agent_id ?? "unmapped"} className="border-t">
              <th scope="row" className="py-2 pr-3 font-medium">{r.agent_name}</th>
              <td className="px-2 text-right">{count(r.active_days)}</td>
              <td className="px-2 text-right">{count(r.calls)}</td>
              <td className="px-2 text-right">{count(r.calls_per_day)}</td>
              <td className="px-2 text-right">{count(r.unique_numbers_per_day)}</td>
              <td className="px-2 text-right">{count(r.presentations)}</td>
              <td className="px-2 text-right">{count(r.presentations_per_day)}</td>
              <td className="px-2 text-right">{count(r.sales)}</td>
              <td className="whitespace-nowrap px-2 text-right">{closeRate(r)}</td>
              <td className="px-2 text-right">{count(r.unknown_duration + r.rounded_five)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function TrainingCallAudit() {
  const { user, isManager } = useAuth();
  const { canView } = useCanViewSoldCalls();
  // Admin, manager or call-access grant. Only a leader sees the agency benchmark (Sam 2026-12-18).
  const leader = canView || isManager;
  const [days, setDays] = useState(30);
  const [team, setTeam] = useState(false);
  const [agentId, setAgentId] = useState<string | null>(null);
  const showTeam = canView && team;
  const audit = useQuery({
    queryKey: ["training-call-audit", user?.id, days, showTeam],
    queryFn: () => getAudit(days, showTeam),
    enabled: !!user,
    staleTime: 60_000,
    gcTime: 0,
  });
  const report = audit.data;
  const personal = report?.rows.find((row) => row.agent_id === agentId) ?? report?.rows[0];
  const scorecardRows = showTeam ? report?.rows ?? [] : personal ? [personal] : [];
  const imported = report?.last_import_at ? new Date(report.last_import_at) : null;

  return (
    <GlassCard className="space-y-5 p-4 sm:p-5" aria-label="Call audit">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-xl font-semibold tracking-tight sm:text-2xl">{showTeam ? "Agency performance" : "My performance"}</h2>
          <p className="text-sm text-muted-foreground">A presentation is a {DIALER} call recorded at more than five minutes.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canView && <Button size="sm" variant="outline" onClick={() => setTeam(!team)}>{showTeam ? "My activity" : "All agents"}</Button>}
          {[7, 30].map((period) => (
            <Button key={period} size="sm" variant={days === period ? "default" : "outline"} aria-pressed={days === period} onClick={() => setDays(period)}>{period} days</Button>
          ))}
        </div>
      </div>
      {audit.isPending && <p role="status" className="text-sm text-muted-foreground">Loading call activity…</p>}
      {audit.isError && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span role="alert">Call activity could not be refreshed.</span>
          <Button size="sm" variant="outline" disabled={audit.isFetching} onClick={() => void audit.refetch()}>Retry</Button>
        </div>
      )}
      {report && (
        <>
          <p className="text-xs text-muted-foreground">
            {dateLabel(report.from_day)}–{dateLabel(report.through_day)} · Arizona time · Last {DIALER} import {imported ? imported.toLocaleString("en-US", { timeZone: "America/Phoenix", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "unavailable"}
          </p>
          {!showTeam && report.rows.length > 1 && (
            <label className="block text-sm font-medium">
              Linked agent account{" "}
              <select className="rounded-md border bg-background px-2 py-1" value={personal?.agent_id ?? ""}
                onChange={(event) => setAgentId(event.target.value)}>
                {report.rows.map((row) => <option key={row.agent_id} value={row.agent_id ?? ""}>{row.agent_name}</option>)}
              </select>
            </label>
          )}
          {scorecardRows.length > 0 ? (
            <TrainingScorecard rows={scorecardRows} team={showTeam} benchmark={leader ? report.benchmark : null} leader={leader}
              fromDay={report.from_day} throughDay={report.through_day} />
          ) : (
            <p className="text-sm text-muted-foreground">
              {showTeam ? "No call logs in this date range." : <>No calls are linked to your Galaxy account in this date range. If you dialed, open a ticket and we will link your {DIALER} calls.{" "}
                <Link className="font-medium text-primary underline" to={SUPPORT_DESK_PATH}>Open Support Desk</Link></>}
            </p>
          )}
          <TrainingAssignmentCoverage days={days} team={showTeam} userId={user?.id} leader={leader} />
          {showTeam && scorecardRows.length > 0 && (
            <details className="rounded-xl border p-3">
              <summary className="cursor-pointer text-sm font-medium">All agent metrics</summary>
              <TeamAudit rows={scorecardRows} />
            </details>
          )}
          {!showTeam && personal && <PersonalAudit row={personal} leader={leader} />}
          <TrainingCallSources days={days} team={showTeam} userId={user?.id} leader={leader} />
          {leader && (
            <details className="space-y-3 rounded-xl border p-3">
              <summary className="cursor-pointer text-sm font-medium">Call evidence and data gaps</summary>
              <TrainingLeadCallEvidence days={days} team={showTeam} userId={user?.id} />
            </details>
          )}
          <p className="text-xs text-muted-foreground">
            Daily averages use days with logged calls. Close rate uses Completed Sale results on confirmed presentations. Sales on other calls count in total sales. Rounded five-minute calls are excluded from presentations.
          </p>
        </>
      )}
    </GlassCard>
  );
}
