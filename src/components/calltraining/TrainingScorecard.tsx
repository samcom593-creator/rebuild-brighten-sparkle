import { useState } from "react";
import { Link } from "react-router-dom";
import { dispositionLabel } from "@/lib/readymodeDispositions";

export interface ScorecardDay {
  day: string;
  calls: number;
  unique_numbers: number;
  presentations: number;
  sales: number;
}

export interface ScorecardRow {
  agent_id: string | null;
  agent_name: string;
  active_days: number;
  calls: number;
  calls_today: number;
  calls_per_day: number;
  unique_numbers_per_day: number;
  presentations: number;
  presentations_today: number;
  presentations_per_day: number;
  presentation_sales: number;
  sales: number;
  close_pct: number | null;
  unknown_duration: number;
  rounded_five: number;
  days: ScorecardDay[] | null;
  results: { result: string; calls: number; presentations: number }[] | null;
}

export interface ScorecardBenchmark {
  agents: number;
  calls_per_day: number;
  unique_numbers_per_day: number;
  presentations_per_day: number;
  presentations: number;
  presentation_sales: number;
  close_pct: number | null;
}

const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });
const show = (n: number) => number.format(n);
const percent = (n: number, total: number) => total ? `${show(100 * n / total)}%` : "—";
const dayLabel = (day: string) => new Date(day + "T12:00:00Z").toLocaleDateString("en-US", {
  month: "short", day: "numeric", timeZone: "UTC",
});

function Metric({ label, value, detail }: { label: string; value: string; detail: string }) {
  return (
    <div className="min-w-0 rounded-xl border bg-background/50 p-3 sm:p-4">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">{value}</dd>
      <dd className="mt-1 text-xs leading-relaxed text-muted-foreground">{detail}</dd>
    </div>
  );
}

function ConversionFunnel({ calls, presentations, sold }: { calls: number; presentations: number; sold: number }) {
  const stages = [
    { label: "Logged calls", value: calls, detail: "All Readymode call logs", color: "bg-primary" },
    { label: "Presentations", value: presentations, detail: `${percent(presentations, calls)} of logged calls`, color: "bg-cyan-500" },
    { label: "Sales on presentations", value: sold, detail: `${percent(sold, presentations)} of presentations`, color: "bg-emerald-500" },
  ];
  return (
    <section className="rounded-xl border p-4">
      <h3 className="font-semibold">Conversion funnel</h3>
      <p className="mb-4 mt-1 text-xs text-muted-foreground">Each bar shows its share of the previous stage.</p>
      <ol className="space-y-3">
        {stages.map((stage, index) => {
          const prior = stages[index - 1]?.value ?? calls;
          return (
            <li key={stage.label}>
              <div className="flex items-center justify-between gap-2 text-sm">
                <span>{stage.label}</span><span className="font-semibold tabular-nums">{show(stage.value)}</span>
              </div>
              <div className="my-1.5 h-2.5 rounded-full bg-muted" aria-hidden="true">
                <div className={`h-full rounded-full ${stage.color}`} style={{ width: percent(stage.value, prior) === "—" ? 0 : percent(stage.value, prior) }} />
              </div>
              <div className="text-xs text-muted-foreground">{stage.detail}</div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const trendOptions = { calls: "Calls", unique_numbers: "Unique numbers", presentations: "Presentations", sales: "Sales" };

function DailyTrend({ days, fromDay, throughDay }: { days: ScorecardDay[]; fromDay: string; throughDay: string }) {
  const [metric, setMetric] = useState<keyof typeof trendOptions>("calls");
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const indexed = new Map(days.map((day) => [day.day, day]));
  const begin = Date.parse(fromDay);
  const end = Date.parse(throughDay);
  const calendar = Array.from({ length: Math.min(30, Math.max(0, Math.round((end - begin) / 86400000) + 1)) }, (_, offset) => {
    const day = new Date(begin + offset * 86400000).toISOString().slice(0, 10);
    return { day, value: indexed.get(day)?.[metric] ?? 0 };
  });
  const peak = Math.max(1, ...calendar.map((point) => point.value));
  const active = calendar.find((point) => point.day === selectedDay) ?? calendar.at(-1);
  return (
    <section className="min-w-0 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Daily activity</h3>
        <label className="text-xs text-muted-foreground">Chart metric{" "}
          <select className="rounded-md border bg-background px-2 py-1 text-foreground" value={metric}
            onChange={(event) => setMetric(event.target.value as keyof typeof trendOptions)}>
            {Object.entries(trendOptions).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
      </div>
      <div className="mt-3 flex h-28 items-end gap-px rounded-md border-b bg-muted/35 px-1 sm:gap-1">
        {calendar.map((point) => (
          <button key={point.day} type="button" title={`${dayLabel(point.day)} · ${show(point.value)} ${trendOptions[metric].toLowerCase()}`}
            aria-label={`${dayLabel(point.day)}, ${show(point.value)} ${trendOptions[metric].toLowerCase()}`}
            aria-pressed={active?.day === point.day} onClick={() => setSelectedDay(point.day)} onFocus={() => setSelectedDay(point.day)}
            className="flex h-full min-w-0 flex-1 items-end rounded-t-sm outline-none hover:bg-primary/10 focus-visible:ring-1 focus-visible:ring-primary">
            <span aria-hidden="true" className={`w-full rounded-t-sm ${active?.day === point.day ? "bg-primary" : "bg-primary/55"}`}
              style={{ height: point.value === 0 ? "2px" : `${Math.max(4, 100 * point.value / peak)}%` }} />
          </button>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-muted-foreground">
        <span>{dayLabel(fromDay)}</span><span>{dayLabel(throughDay)}</span>
      </div>
      {active && <p aria-live="polite" className="mt-2 text-sm font-medium tabular-nums">{dayLabel(active.day)} · {show(active.value)} {trendOptions[metric].toLowerCase()}</p>}
    </section>
  );
}

function Benchmarks({ row, benchmark }: { row: ScorecardRow; benchmark: ScorecardBenchmark }) {
  const entries = [
    { label: "Calls per dialing day", current: row.calls_per_day, average: benchmark.calls_per_day, unit: "" },
    { label: "Unique numbers per dialing day", current: row.unique_numbers_per_day, average: benchmark.unique_numbers_per_day, unit: "" },
    { label: "Presentations per dialing day", current: row.presentations_per_day, average: benchmark.presentations_per_day, unit: "" },
    { label: "Presentation close rate", current: row.close_pct, average: benchmark.close_pct, unit: "%" },
  ];
  return (
    <section className="rounded-xl border p-4">
      <h3 className="font-semibold">Your numbers vs. the agency average</h3>
      <p className="mt-1 text-xs text-muted-foreground">Benchmark from {benchmark.agents} active agents with linked calls.</p>
      <ul className="mt-3 grid gap-3 md:grid-cols-2">
        {entries.map(({ label, current, average, unit }) => {
          const max = Math.max(current ?? 0, average ?? 0, 1);
          return (
            <li key={label} className="rounded-lg bg-muted/35 p-3 text-sm">
              <p className="font-medium">{label}</p>
              <div className="my-2 space-y-1" aria-hidden="true">
                <div className="h-1.5 rounded-full bg-primary" style={{ width: `${100 * (current ?? 0) / max}%` }} />
                <div className="h-1.5 rounded-full bg-muted-foreground/50" style={{ width: `${100 * (average ?? 0) / max}%` }} />
              </div>
              <p className="text-xs text-muted-foreground">You {current === null ? "—" : show(current) + unit} · Agency {average === null ? "—" : show(average) + unit}</p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const missingResult = (value: string) => /^(not available|no result logged|unknown|n\/a|unavailable|)$/i.test(value.trim());

function evidenceGap(row: ScorecardRow, team = false) {
  const missing = (row.results ?? []).reduce((n, r) => n + (missingResult(r.result) ? r.presentations : 0), 0);
  if (missing || (!team && !row.results?.length && row.presentations > row.presentation_sales)) return "Check presentation results";
  if (row.calls && (row.unknown_duration + row.rounded_five) / row.calls >= 0.1) return "Check call timing";
  return null;
}

// leader: admin, manager or call-access grant. An agent sees this card only when the recent week is up, and never a
// week with no presentations (no "0 of N", no 0% bar). A leader also sees a flat or lower week (Sam 2026-12-18).
function PracticeTrend({ row, start, end, leader }: { row: ScorecardRow; start: string; end: string; leader: boolean }) {
  const day = 86400000;
  const until = Date.parse(end);
  if (!(until - Date.parse(start) >= 14 * day)) return null;
  const weeks = [14, 7].map(offset => {
    const begin = until - offset * day;
    const days = (row.days ?? []).filter(d => Date.parse(d.day) >= begin && Date.parse(d.day) < begin + 7 * day);
    const calls = days.reduce((n, d) => n + d.calls, 0);
    const presentations = days.reduce((n, d) => n + d.presentations, 0);
    return { calls, presentations, label: dayLabel(new Date(begin).toISOString().slice(0, 10)) };
  });
  if (weeks.some(w => w.calls < 30)) return null;
  const [before, recent] = weeks;
  const gain = 100 * (recent.presentations / recent.calls - before.presentations / before.calls);
  if (!leader && gain < 0.1) return null;
  return <section className="rounded-xl border p-4 text-sm">
    <h3 className="font-bold">Calls to presentations · Two complete weeks</h3>
    {weeks.filter(w => leader || w.presentations > 0).map(w => <div className="mt-2" key={w.label}>
      <p>From {w.label} · {w.presentations} of {w.calls} calls · {percent(w.presentations, w.calls)}</p>
      <div className="mt-1 h-2 rounded-full bg-muted"><div className="h-full rounded-full bg-primary" style={{width: (100 * w.presentations / w.calls) + "%"}} /></div>
    </div>)}
    <p className="mt-3">{gain >= 0.1 ? "Up " + show(gain) + " percentage points. Save the opening that worked." : "Compare lead mix and try one opening for the next block."}</p>
    <Link className="inline-flex min-h-11 items-center font-semibold text-primary underline" to="/dashboard/training/library?tab=calls">Review a call and save a takeaway</Link>
  </section>;
}

function Coaching({ row, benchmark, leader }: { row: ScorecardRow; benchmark: ScorecardBenchmark | null; leader: boolean }) {
  const dailyGap = Math.max(0, Math.round((benchmark?.calls_per_day ?? 0) - row.calls_per_day));
  const presentationGap = Math.max(0, (benchmark?.presentations_per_day ?? 0) - row.presentations_per_day);
  const enoughPresentations = row.presentations >= 10;
  const openPresentations = row.presentations - row.presentation_sales;
  const lossResults = (row.results ?? []).filter((r) => r.presentations > 0 && !missingResult(r.result) && r.result.toLowerCase() !== "completed sale")
    .sort((a, b) => b.presentations - a.presentations).slice(0, 4);
  const closeGap = enoughPresentations && (row.presentation_sales === 0
    || (row.close_pct != null && benchmark?.close_pct != null && row.close_pct < benchmark.close_pct));
  const enoughCalls = row.calls >= 30;
  const conversionGap = row.presentations === 0 || (presentationGap > 0 && benchmark && benchmark.calls_per_day > 0
    && row.presentations / row.calls < benchmark.presentations_per_day / benchmark.calls_per_day);
  const gap = evidenceGap(row);
  // A leader gets the data check. An agent gets the one move that fixes missing results, framed as the next step;
  // call timing comes from the import, which an agent cannot change, so it never becomes an agent's coaching action.
  const agentResults = !leader && gap === "Check presentation results";
  const focus = gap && leader
    ? { title: gap, detail: "Verify the recording and disposition before assessing conversion. Save one observation from a confirmed call.", link: "Review my calls", path: "/dashboard/training/library?tab=calls" }
    : agentResults
    ? { title: "Log the result after every call", detail: "Pick the result that matches each conversation before you dial the next number. Then play a top call and write down one move to use on your next presentation.", link: "Watch top calls", path: "/dashboard/training/library?tab=calls" }
    : closeGap
    ? { title: "Improve the close", detail: `You closed ${show(row.presentation_sales)} of ${show(row.presentations)} presentations. Review two calls that reached the offer. Practice the first objection and ask for one clear next step.`, link: "Practice objections", path: "/dashboard/training/library?tab=objections" }
    : enoughCalls && conversionGap
      ? { title: "Turn more calls into presentations", detail: `You logged ${show(row.presentations_per_day)} presentations per dialing day. Check reach and lead mix, then listen to one strong opening and practice the move into discovery.`, link: "Watch top calls", path: "/dashboard/training/library?tab=calls" }
      : dailyGap > 0
        ? { title: "Work more eligible leads", detail: `You averaged ${show(dailyGap)} fewer calls per dialing day than the agency. Work due callbacks and ready leads first. Use the next dialing day to see whether more attempts produce more conversations.`, link: "Open My Leads", path: "/dashboard/my-leads" }
        : !enoughCalls
          ? { title: "Build a larger call sample", detail: "Work your next group of eligible leads and record a result after each call. Use the next dialing day to see what changes.", link: "Open My Leads", path: "/dashboard/my-leads" }
          : { title: "Sharpen the next-step ask", detail: "Review a presentation that stalled and use a top call as a reference. Write down the discovery question, objection response, and next-step ask you want to try on your next call.", link: "Watch top calls", path: "/dashboard/training/library?tab=calls" };
  return (
    <section className="rounded-xl border border-primary/30 bg-primary/5 p-4">
      <p className="text-xs font-semibold text-primary">Next coaching action</p>
      <h3 className="mt-1 font-semibold">{focus.title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{focus.detail}</p>
      {row.presentations > 0 && !enoughPresentations && <p className="mt-2 text-xs text-muted-foreground">You have {row.presentations} presentations in this period. Use the close rate as an early signal.</p>}
      <Link className="mt-2 inline-block text-sm font-medium text-primary underline" to={focus.path}>{focus.link}</Link>
      {!gap && lossResults.length > 0 && (
        <div className="mt-4 border-t pt-3">
          <h4 className="text-sm font-semibold">Common results on presentations without a sale</h4>
          <ul className="mt-2 space-y-2">
            {lossResults.map((result) => (
              <li key={result.result}>
                <div className="flex justify-between gap-2 text-xs">
                  <span>{dispositionLabel(result.result)}</span><span className="tabular-nums">{show(result.presentations)} · {percent(result.presentations, openPresentations)}</span>
                </div>
                <div className="mt-1 h-1.5 rounded-full bg-muted" aria-hidden="true">
                  <div className="h-full rounded-full bg-primary/55" style={{ width: percent(result.presentations, openPresentations) }} />
                </div>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">These are logged outcomes. A call review can show where the conversation stalled.</p>
        </div>
      )}
    </section>
  );
}

function PresentationScenario({ row }: { row: ScorecardRow }) {
  const [extra, setExtra] = useState("1");
  const extraPresentations = Number(extra) * row.active_days;
  if (row.presentations < 10) return null;
  return (
    <section className="rounded-xl border p-4">
      <h3 className="font-semibold">Plan your next dialing block</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <label>Extra presentations per dialing day{" "}
          <select className="rounded-md border bg-background px-2 py-1" value={extra} onChange={(event) => setExtra(event.target.value)}>
            <option value="1">1</option><option value="2">2</option><option value="3">3</option>
          </select>
        </label>
      </div>
      <p className="mt-2 text-sm" aria-live="polite">
        At your current close rate, {show(extraPresentations)} extra presentations over {show(row.active_days)} dialing days would translate to about <strong>{show(extraPresentations * row.presentation_sales / row.presentations)} additional sales</strong>.
      </p>
      <p className="mt-1 text-xs text-muted-foreground">Scenario uses your observed presentation close rate and the same number of dialing days. Results depend on lead mix and call quality.</p>
    </section>
  );
}

function TeamComparison({ rows }: { rows: ScorecardRow[] }) {
  const [sort, setSort] = useState<"sales" | "presentations" | "calls">("sales");
  const mapped = rows.filter((row) => row.agent_id);
  const leaders = [...mapped].sort((a, b) => b[sort] - a[sort] || a.agent_name.localeCompare(b.agent_name)).slice(0, 6);
  const max = Math.max(1, ...leaders.map((row) => row[sort]));
  return (
    <section className="rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Agent comparison</h3>
        <label className="text-xs text-muted-foreground">Rank by{" "}
          <select className="rounded-md border bg-background px-2 py-1 text-foreground" value={sort}
            onChange={(event) => setSort(event.target.value as typeof sort)}>
            <option value="sales">Sales</option><option value="presentations">Presentations</option><option value="calls">Calls</option>
          </select>
        </label>
      </div>
      {leaders.length === 0 ? <p className="mt-3 text-sm text-muted-foreground">No calls linked to agents.</p> : (
        <ol className="mt-3 space-y-3">
          {leaders.map((row) => (
            <li key={row.agent_id}>
              <div className="flex justify-between gap-2 text-sm"><span>{row.agent_name}</span><span className="font-semibold tabular-nums">{show(row[sort])}</span></div>
              <div className="mt-1 h-2 rounded-full bg-muted" aria-hidden="true">
                <div className="h-full rounded-full bg-primary" style={{ width: `${100 * row[sort] / max}%` }} />
              </div>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * leader: admin, manager or call-access grant. delayed: no call has imported in over 24 hours; the caller only sets it
 * for a leader, because the newest import also goes quiet on weekends and holidays when nobody dials.
 */
export function TrainingScorecard({ rows, team, benchmark, fromDay, throughDay, delayed = false, leader = false }: {
  delayed?: boolean; leader?: boolean; rows: ScorecardRow[]; team: boolean; benchmark: ScorecardBenchmark | null; fromDay: string; throughDay: string;
}) {
  const sum = (key: "calls" | "calls_today" | "presentations" | "presentations_today" | "sales" | "presentation_sales") =>
    rows.reduce((total, row) => total + row[key], 0);
  const calls = sum("calls"), presentations = sum("presentations"), sales = sum("sales"), sold = sum("presentation_sales");
  const personal = team ? null : rows[0];
  const timingGaps = rows.reduce((total, row) => total + row.unknown_duration + row.rounded_five, 0);

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        <Metric label="Readymode calls" value={show(calls)} detail={`${show(sum("calls_today"))} today${personal ? ` · ${show(personal.calls_per_day)}/dialing day` : ""}`} />
        <Metric label="Presentations" value={show(presentations)} detail={`${show(sum("presentations_today"))} today${personal ? ` · ${show(personal.presentations_per_day)}/dialing day` : ""}`} />
        <Metric label="Presentation close rate" value={percent(sold, presentations)} detail={`${show(sold)} sales on ${show(presentations)} confirmed presentations`} />
        <Metric label="Completed Sale results" value={show(sales)} detail={`${show(sales - sold)} on other calls`} />
      </dl>
      {team && benchmark && (
        <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">
          Average per active agent’s dialing day · {show(benchmark.calls_per_day)} calls · {show(benchmark.unique_numbers_per_day)} unique numbers · {show(benchmark.presentations_per_day)} presentations
        </p>
      )}
      {personal && (
        <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">
          {show(personal.active_days)} dialing days · {show(personal.unique_numbers_per_day)} unique numbers per dialing day · {percent(presentations, calls)} of logged calls became presentations
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        <ConversionFunnel calls={calls} presentations={presentations} sold={sold} />
        {team ? <TeamComparison rows={rows} /> : <DailyTrend days={personal?.days ?? []} fromDay={fromDay} throughDay={throughDay} />}
      </div>
      {delayed && <p role="status" className="rounded-xl border p-4 text-sm">No new calls have imported in over 24 hours. Coaching and projections are paused until calls import again.</p>}
      {team && !delayed && <details className="rounded-xl border p-4 text-sm">
        <summary className="cursor-pointer font-bold">Coaching priorities</summary>
        {rows.filter(r => r.agent_id).map(r => <p key={r.agent_id} className="mt-2 border-t pt-2">
          <strong>{r.agent_name} ·</strong> {evidenceGap(r, true) ?? (r.presentations >= 10 && r.presentation_sales === 0 ? "Verify results, then review the offer" : r.calls >= 30 && !r.presentations ? "Check reach and opening" : "Review a sample together")}
        </p>)}
      </details>}
      {personal && !delayed && !evidenceGap(personal) && <PracticeTrend row={personal} start={fromDay} end={throughDay} leader={leader} />}
      {personal && leader && !delayed && !evidenceGap(personal) && benchmark && <Benchmarks row={personal} benchmark={benchmark} />}
      {personal && !delayed && <Coaching row={personal} benchmark={benchmark} leader={leader} />}
      {personal && !delayed && !evidenceGap(personal) && <PresentationScenario row={personal} />}
      {timingGaps > 0 && <p className="text-xs text-muted-foreground">{show(timingGaps)} calls have ambiguous or missing duration. Galaxy leaves them out of the presentation count.</p>}
    </div>
  );
}
