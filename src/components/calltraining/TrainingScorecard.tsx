import { useState } from "react";
import { Link } from "react-router-dom";
import { dispositionLabel } from "@/lib/readymodeDispositions";
import { DIALER_LABEL } from "@/lib/dialerBrand";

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

function Metric({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="min-w-0 rounded-xl border bg-background/50 p-3 sm:p-4">
      <dt className="text-xs font-medium text-muted-foreground">{label}</dt>
      <dd className="mt-1 text-2xl font-semibold tracking-tight tabular-nums sm:text-3xl">{value}</dd>
      {detail && <dd className="mt-1 text-xs leading-relaxed text-muted-foreground">{detail}</dd>}
    </div>
  );
}

function ConversionFunnel({ calls, presentations, sold, positiveOnly }: { calls: number; presentations: number; sold: number; positiveOnly: boolean }) {
  const stages = [
    { label: "Logged calls", value: calls, detail: DIALER_LABEL.allCallLogs, color: "bg-primary" },
    { label: "Presentations", value: presentations, detail: `${percent(presentations, calls)} of logged calls`, color: "bg-cyan-500" },
    { label: "Sales on presentations", value: sold, detail: `${percent(sold, presentations)} of presentations`, color: "bg-emerald-500" },
  ].filter((stage) => !positiveOnly || stage.value > 0);
  // An agent's funnel only shows stages they have reached; one stage alone is not a funnel.
  if (positiveOnly && stages.length < 2) return null;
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

function DailyTrend({ days, fromDay, throughDay, positiveOnly }: { days: ScorecardDay[]; fromDay: string; throughDay: string; positiveOnly: boolean }) {
  const [metric, setMetric] = useState<keyof typeof trendOptions>("calls");
  // An agent can chart only what they have logged in this period, so no metric opens on an empty chart.
  const options = (Object.keys(trendOptions) as (keyof typeof trendOptions)[])
    .filter((key) => !positiveOnly || key === "calls" || days.some((day) => day[key] > 0));
  // The linked-agent selector swaps rows without remounting, so a metric the new row cannot chart falls back to calls.
  const shown = options.includes(metric) ? metric : "calls";
  const unit = trendOptions[shown].toLowerCase();
  const [selectedDay, setSelectedDay] = useState<string | null>(null);
  const indexed = new Map(days.map((day) => [day.day, day]));
  const begin = Date.parse(fromDay);
  const end = Date.parse(throughDay);
  const calendar = Array.from({ length: Math.min(30, Math.max(0, Math.round((end - begin) / 86400000) + 1)) }, (_, offset) => {
    const day = new Date(begin + offset * 86400000).toISOString().slice(0, 10);
    return { day, value: indexed.get(day)?.[shown] ?? 0 };
  });
  const peak = Math.max(1, ...calendar.map((point) => point.value));
  // An agent's caption only ever names a day with activity; a leader can inspect any day, zeros included.
  const picked = calendar.find((point) => point.day === selectedDay && (!positiveOnly || point.value > 0));
  const active = picked ?? (positiveOnly ? [...calendar].reverse().find((point) => point.value > 0) : calendar.at(-1));
  return (
    <section className="min-w-0 rounded-xl border p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Daily activity</h3>
        <label className="text-xs text-muted-foreground">Chart metric{" "}
          <select className="rounded-md border bg-background px-2 py-1 text-foreground" value={shown}
            onChange={(event) => setMetric(event.target.value as keyof typeof trendOptions)}>
            {options.map((value) => <option key={value} value={value}>{trendOptions[value]}</option>)}
          </select>
        </label>
      </div>
      <div className="mt-3 flex h-28 items-end gap-px rounded-md border-b bg-muted/35 px-1 sm:gap-1">
        {calendar.map((point) => positiveOnly && point.value === 0 ? (
          <span key={point.day} aria-hidden="true" className="flex h-full min-w-0 flex-1 items-end">
            <span className="w-full rounded-t-sm bg-primary/25" style={{ height: "2px" }} />
          </span>
        ) : (
          <button key={point.day} type="button" title={`${dayLabel(point.day)} · ${show(point.value)} ${unit}`}
            aria-label={`${dayLabel(point.day)}, ${show(point.value)} ${unit}`}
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
      {active && <p aria-live="polite" className="mt-2 text-sm font-medium tabular-nums">{dayLabel(active.day)} · {show(active.value)} {unit}</p>}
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

// Sam 2026-12-18: coaching on an agent screen is goal-forward. It never measures the agent against the agency,
// never counts what did not close, and never labels a call as a failure. Leaders (admin, manager, call-access grant)
// still see the agency benchmark and the results on presentations that did not close.
function Coaching({ row, benchmark, leader }: { row: ScorecardRow; benchmark: ScorecardBenchmark | null; leader: boolean }) {
  const behindOnCalls = leader && benchmark != null && row.calls_per_day < benchmark.calls_per_day;
  const presentationGap = leader && benchmark != null && row.presentations_per_day < benchmark.presentations_per_day;
  const enoughPresentations = row.presentations >= 10;
  const openPresentations = row.presentations - row.presentation_sales;
  const otherResults = leader ? (row.results ?? []).filter((r) => r.presentations > 0 && r.result.toLowerCase() !== "completed sale")
    .sort((a, b) => b.presentations - a.presentations).slice(0, 4) : [];
  const closeFocus = enoughPresentations && (row.presentation_sales === 0
    || (leader && row.close_pct != null && benchmark?.close_pct != null && row.close_pct < benchmark.close_pct));
  const enoughCalls = row.calls >= 30;
  const presentationFocus = row.presentations === 0 || (presentationGap && benchmark != null && benchmark.calls_per_day > 0
    && row.presentations / row.calls < benchmark.presentations_per_day / benchmark.calls_per_day);
  const focus = closeFocus
    ? { title: "Practice the close", detail: "Review two of your calls that reached the offer. Practice the first objection and ask for one clear next step on your next presentation.", link: "Practice objections", path: "/dashboard/training/library?tab=objections" }
    : enoughCalls && presentationFocus
      ? { title: "Turn more calls into presentations", detail: "Aim for one more presentation each dialing day. Listen to one strong opening, then practice the move into discovery.", link: "Watch top calls", path: "/dashboard/training/library?tab=calls" }
      : behindOnCalls
        ? { title: "Add one more dialing block", detail: "Work due callbacks and ready leads first, then add one more block of calls. More attempts make more conversations.", link: "Open My Leads", path: "/dashboard/my-leads" }
        : !enoughCalls
          ? { title: "Build your call rhythm", detail: "Work your next group of ready leads and record a result after each call. Every call you log sharpens this coaching.", link: "Open My Leads", path: "/dashboard/my-leads" }
          : { title: "Sharpen the next-step ask", detail: "Play one of your presentations next to a top call. Write down the discovery question, objection response and next-step ask you want to use on your next call.", link: "Watch top calls", path: "/dashboard/training/library?tab=calls" };
  return (
    <section className="rounded-xl border border-primary/30 bg-primary/5 p-4">
      <p className="text-xs font-semibold text-primary">Next coaching action</p>
      <h3 className="mt-1 font-semibold">{focus.title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{focus.detail}</p>
      <Link className="mt-2 inline-block text-sm font-medium text-primary underline" to={focus.path}>{focus.link}</Link>
      {otherResults.length > 0 && (
        <div className="mt-4 border-t pt-3">
          <h4 className="text-sm font-semibold">Results on presentations that did not close</h4>
          <ul className="mt-2 space-y-2">
            {otherResults.map((result) => (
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
          <p className="mt-2 text-xs text-muted-foreground">These are logged outcomes. A call review shows where the conversation turned.</p>
        </div>
      )}
    </section>
  );
}

function PresentationScenario({ row }: { row: ScorecardRow }) {
  const [extra, setExtra] = useState("1");
  if (row.presentations < 10 || row.presentation_sales === 0) return null;
  const projection = (perDay: number) => perDay * row.active_days * row.presentation_sales / row.presentations;
  // show() rounds to one decimal, so a choice whose projection rounds to 0 would read "about 0 additional sales".
  const choices = [1, 2, 3].filter((perDay) => show(projection(perDay)) !== "0");
  if (choices.length === 0) return null;
  const perDay = choices.includes(Number(extra)) ? Number(extra) : choices[0];
  const extraPresentations = perDay * row.active_days;
  return (
    <section className="rounded-xl border p-4">
      <h3 className="font-semibold">Plan your next dialing block</h3>
      <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
        <label>Extra presentations per dialing day{" "}
          <select className="rounded-md border bg-background px-2 py-1" value={String(perDay)} onChange={(event) => setExtra(event.target.value)}>
            {choices.map((choice) => <option key={choice} value={String(choice)}>{choice}</option>)}
          </select>
        </label>
      </div>
      <p className="mt-2 text-sm" aria-live="polite">
        At your current close rate, {show(extraPresentations)} extra presentations over {show(row.active_days)} dialing days would translate to about <strong>{show(projection(perDay))} additional sales</strong>.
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
 * leader: admin, manager or call-access grant. Only a leader sees the agency benchmark and the results on
 * presentations that did not close; an agent sees their own numbers and one goal-forward coaching action.
 */
export function TrainingScorecard({ rows, team, benchmark, fromDay, throughDay, leader = false }: {
  rows: ScorecardRow[]; team: boolean; benchmark: ScorecardBenchmark | null; fromDay: string; throughDay: string; leader?: boolean;
}) {
  const sum = (key: "calls" | "calls_today" | "presentations" | "presentations_today" | "sales" | "presentation_sales") =>
    rows.reduce((total, row) => total + row[key], 0);
  const calls = sum("calls"), presentations = sum("presentations"), sales = sum("sales"), sold = sum("presentation_sales");
  const personal = team ? null : rows[0];
  const timingGaps = rows.reduce((total, row) => total + row.unknown_duration + row.rounded_five, 0);
  // Sam 2026-12-18: an agent's own card shows only what they have done. No zero tiles, no 0% bars, no "0 today".
  // Leaders and the team view keep every number.
  const positiveOnly = !team && !leader;
  const parts = (...items: (string | false)[]) => items.filter(Boolean).join(" · ") || undefined;
  const today = (n: number) => (n > 0 || !positiveOnly) && `${show(n)} today`;
  const metrics = [
    { key: "calls", count: calls, label: DIALER_LABEL.calls, value: show(calls),
      detail: parts(today(sum("calls_today")), personal ? `${show(personal.calls_per_day)}/dialing day` : false) },
    { key: "presentations", count: presentations, label: "Presentations", value: show(presentations),
      detail: parts(today(sum("presentations_today")), personal ? `${show(personal.presentations_per_day)}/dialing day` : false) },
    { key: "close", count: sold, label: "Presentation close rate", value: percent(sold, presentations),
      detail: `${show(sold)} sales on ${show(presentations)} confirmed presentations` },
    { key: "sales", count: sales, label: "Completed Sale results", value: show(sales),
      detail: parts((sales - sold > 0 || !positiveOnly) && `${show(sales - sold)} on other calls`) },
  ].filter((metric) => !positiveOnly || metric.count > 0);

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
        {metrics.map((metric) => <Metric key={metric.key} label={metric.label} value={metric.value} detail={metric.detail} />)}
      </dl>
      {team && benchmark && (
        <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">
          Average per active agent’s dialing day · {show(benchmark.calls_per_day)} calls · {show(benchmark.unique_numbers_per_day)} unique numbers · {show(benchmark.presentations_per_day)} presentations
        </p>
      )}
      {personal && (
        <p className="rounded-lg bg-muted/40 p-3 text-sm text-muted-foreground">
          {show(personal.active_days)} dialing days · {show(personal.unique_numbers_per_day)} unique numbers per dialing day
          {(presentations > 0 || !positiveOnly) && ` · ${percent(presentations, calls)} of logged calls became presentations`}
        </p>
      )}
      <div className="grid gap-3 lg:grid-cols-2">
        <ConversionFunnel calls={calls} presentations={presentations} sold={sold} positiveOnly={positiveOnly} />
        {team ? <TeamComparison rows={rows} /> : <DailyTrend days={personal?.days ?? []} fromDay={fromDay} throughDay={throughDay} positiveOnly={positiveOnly} />}
      </div>
      {personal && leader && benchmark && <Benchmarks row={personal} benchmark={benchmark} />}
      {personal && <Coaching row={personal} benchmark={benchmark} leader={leader} />}
      {personal && <PresentationScenario row={personal} />}
      {timingGaps > 0 && !positiveOnly && <p className="text-xs text-muted-foreground">{show(timingGaps)} calls have ambiguous or missing duration. Galaxy leaves them out of the presentation count.</p>}
    </div>
  );
}
