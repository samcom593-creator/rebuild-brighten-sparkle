import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useAuth } from "@/hooks/useAuth";
import { useCanViewSoldCalls } from "@/hooks/useSoldCallKeys";
import { looseSupabase } from "@/lib/looseSupabase";
import { TrainingAssignmentCoverage, TrainingCallSources, TrainingLeadCallEvidence } from "@/components/calltraining/TrainingCallSources";
import { dispositionLabel } from "@/lib/readymodeDispositions";

interface AuditDay {
  day: string;
  calls: number;
  unique_numbers: number;
  presentations: number;
  sales: number;
}

interface AuditRow {
  agent_id: string | null;
  agent_name: string;
  calls: number;
  calls_today: number;
  active_days: number;
  calls_per_day: number;
  unique_numbers: number;
  unique_numbers_per_day: number;
  missing_phone: number;
  presentations: number;
  presentations_today: number;
  presentations_per_day: number;
  sales: number;
  presentation_sales: number;
  close_pct: number | null;
  unknown_duration: number;
  rounded_five: number;
  numeric_durations: number;
  avg_recorded_seconds: number | null;
  avg_presentation_seconds: number | null;
  days: AuditDay[] | null;
  results: { result: string; calls: number; presentations: number }[] | null;
}

interface AuditBenchmark {
  agents: number;
  calls_per_day: number;
  unique_numbers_per_day: number;
  presentations_per_day: number;
  presentations: number;
  presentation_sales: number;
  close_pct: number | null;
}

interface AuditReport {
  from_day: string;
  through_day: string;
  last_import_at: string | null;
  benchmark: AuditBenchmark | null;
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

function AuditMetric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="rounded-lg border p-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-xl font-semibold tabular-nums">{value}</dd>
      <dd className="mt-1 text-xs text-muted-foreground">{detail}</dd>
    </div>
  );
}

function PersonalAudit({ row, benchmark }: { row: AuditRow; benchmark: AuditBenchmark | null }) {
  const mostCommonOpenResult = row.results?.filter((result) => result.presentations > 0 && result.result !== "Completed Sale")
    .sort((a, b) => b.presentations - a.presentations)[0];
  const practice = row.presentations === 0
    ? "Check whether the list is reaching people. Then review a connected call and practice the opening and the transition into discovery."
    : row.presentation_sales === 0
      ? "Review a presentation that ended without a sale. Find the last point where the customer was engaged, then practice the objection and the next-step ask."
      : "Review one presentation that sold and one that did not. Compare how you confirmed the need, handled the first objection, and asked for the next step.";

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <AuditMetric label="Calls" value={count(row.calls)} detail={`${row.calls_per_day} per dialing day · ${row.calls_today} today`} />
        <AuditMetric label="Unique numbers dialed" value={count(row.unique_numbers)} detail={`${row.unique_numbers_per_day} per dialing day`} />
        <AuditMetric label="Presentations" value={count(row.presentations)} detail={`${row.presentations_per_day} per dialing day · ${row.presentations_today} today`} />
        <AuditMetric label="Presentation close rate" value={closeRate(row)} detail={`${row.sales} total Completed Sale results`} />
      </dl>
      {benchmark && (
        <div className="rounded-lg border p-3 text-sm">
          <p className="font-semibold">Team benchmark · {benchmark.agents} active agents with linked calls</p>
          <p className="mt-1 text-muted-foreground">
            Per dialing day, the average agent logged {benchmark.calls_per_day} calls, {benchmark.unique_numbers_per_day} unique numbers, and {benchmark.presentations_per_day} presentations.
            {benchmark.close_pct !== null && ` Across the group, ${benchmark.close_pct}% of presentations closed (${benchmark.presentation_sales}/${benchmark.presentations}).`}
          </p>
        </div>
      )}
      <p className="text-sm text-muted-foreground">
        {row.active_days} dialing days · Average call length {length(row.avg_recorded_seconds)} across {count(row.numeric_durations)} calls with a numeric duration · Average presentation {length(row.avg_presentation_seconds)}
      </p>
      {(row.unknown_duration > 0 || row.rounded_five > 0 || row.missing_phone > 0) && (
        <p className="text-xs text-muted-foreground">
          Duration unavailable for {count(row.unknown_duration)} calls. Readymode rounded {count(row.rounded_five)} calls to five minutes. Phone data unavailable for {count(row.missing_phone)} calls.
        </p>
      )}
      <div className="rounded-lg bg-muted/45 p-3 text-sm">
        <p className="font-semibold">What to practice</p>
        <p className="mt-1 text-muted-foreground">{practice}</p>
        {mostCommonOpenResult && (
          <p className="mt-1 text-muted-foreground">Most common result on presentations without a sale: {dispositionLabel(mostCommonOpenResult.result)} ({count(mostCommonOpenResult.presentations)}). Confirm the reason in the recording.</p>
        )}
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          <Link className="font-medium text-primary underline" to="/dashboard/call-training">Review calls and coaching</Link>
          <Link className="font-medium text-primary underline" to="/dashboard/training/library?tab=calls">Watch top calls</Link>
          <Link className="font-medium text-primary underline" to="/dashboard/training/library?tab=objections">Practice objections</Link>
        </div>
      </div>
      <details className="rounded-lg border p-3">
        <summary className="cursor-pointer text-sm font-medium">Call results and daily activity</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="py-2 text-left font-medium">Readymode results</caption>
            <thead className="text-muted-foreground"><tr><th>Result</th><th className="text-right">Calls</th><th className="text-right">Presentations</th></tr></thead>
            <tbody>
              {row.results?.map((result) => (
                <tr key={result.result} className="border-t"><td className="py-1">{dispositionLabel(result.result)}</td><td className="text-right">{count(result.calls)}</td><td className="text-right">{count(result.presentations)}</td></tr>
              ))}
            </tbody>
          </table>
          <table className="mt-4 w-full text-left text-sm">
            <caption className="py-2 text-left font-medium">Dialing days</caption>
            <thead className="text-muted-foreground"><tr><th>Date</th><th className="text-right">Calls</th><th className="text-right">Unique numbers</th><th className="text-right">Presentations</th><th className="text-right">Sales</th></tr></thead>
            <tbody>
              {row.days?.map((day) => (
                <tr key={day.day} className="border-t"><td className="whitespace-nowrap py-1">{dateLabel(day.day)}</td><td className="text-right">{count(day.calls)}</td><td className="text-right">{count(day.unique_numbers)}</td><td className="text-right">{count(day.presentations)}</td><td className="text-right">{count(day.sales)}</td></tr>
              ))}
            </tbody>
          </table>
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
  const { user } = useAuth();
  const { canView } = useCanViewSoldCalls();
  const [days, setDays] = useState(30);
  const [team, setTeam] = useState(false);
  const showTeam = canView && team;
  const audit = useQuery({
    queryKey: ["training-call-audit", user?.id, days, showTeam],
    queryFn: () => getAudit(days, showTeam),
    enabled: !!user,
    staleTime: 60_000,
    gcTime: 0,
  });
  const report = audit.data;
  const imported = report?.last_import_at ? new Date(report.last_import_at) : null;

  return (
    <GlassCard className="space-y-4 p-4" aria-label="Readymode call audit">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">{showTeam ? "Agent call audit" : "My call audit"}</h2>
          <p className="text-sm text-muted-foreground">A presentation is a Readymode call recorded at more than five minutes.</p>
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
            {dateLabel(report.from_day)}–{dateLabel(report.through_day)} · Arizona time · Last Readymode import {imported ? imported.toLocaleString("en-US", { timeZone: "America/Phoenix", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "unavailable"}
          </p>
          {report.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{showTeam ? "No call logs in this date range." : "No calls are linked to your Galaxy account in this date range. If you dialed, ask your manager to check your Readymode login link."}</p>
          ) : showTeam ? <TeamAudit rows={report.rows} /> : (
            report.rows.map((row) => <PersonalAudit key={row.agent_id} row={row} benchmark={report.benchmark} />)
          )}
          <TrainingAssignmentCoverage days={days} team={showTeam} userId={user?.id} />
          <TrainingCallSources days={days} team={showTeam} userId={user?.id} />
          <TrainingLeadCallEvidence days={days} team={showTeam} userId={user?.id} />
          <p className="text-xs text-muted-foreground">
            Daily averages use days with logged calls. Close rate uses Completed Sale results on confirmed presentations. Sales on other calls count in total sales. Rounded five-minute calls are excluded from presentations.
          </p>
        </>
      )}
    </GlassCard>
  );
}
