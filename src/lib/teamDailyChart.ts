import type { GoldTrendPoint } from "@/components/charts/GoldTrendChart";
import { rollingAverage } from "@/lib/rollingAverage";

// Leaderboard daily team bars (Sam, 2026-12-08). Rows come from galaxy_team_daily, which splits
// galaxy_operations.team_policy_totals by day, so the bars add up to the real team total.
type Period = { start: string; end: string };
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
export type DayRow = { day: string; ap: number; deals: number };

const DAY = 86_400_000;
const keyOf = (t: number) => new Date(t).toISOString().slice(0, 10);
const at = (key: string) => Date.parse(`${key}T00:00:00Z`);
export const shortMoney = (n: number) => (n >= 1000 ? `$${(n / 1000).toFixed(n >= 100_000 ? 0 : 1)}k` : dollars.format(n).replace(/\.00$/, ""));

/** The chart's window: the period itself, or the 14 days ending with it when the period is under a week. */
export function teamChartWindow(start: string, end: string): Period {
  return at(end) - at(start) < 7 * DAY ? { start: keyOf(at(end) - 14 * DAY), end } : { start, end };
}

/** Daily bars for up to ~2 months; weekly bars (Monday start) beyond that so a year stays readable. */
export function teamChartPoints(rows: DayRow[], window: Period): GoldTrendPoint[] {
  const byDay = new Map(rows.map((r) => [r.day, r]));
  const days: DayRow[] = [];
  for (let t = at(window.start); t < at(window.end); t += DAY) {
    const k = keyOf(t);
    days.push({ day: k, ap: Number(byDay.get(k)?.ap ?? 0), deals: Number(byDay.get(k)?.deals ?? 0) });
  }
  const weekly = days.length > 62;
  const buckets: Array<DayRow & { last: string }> = [];
  for (const d of days) {
    const weekday = (new Date(at(d.day)).getUTCDay() + 6) % 7;
    const head = weekly && weekday !== 0 && buckets.length ? buckets[buckets.length - 1] : null;
    if (head) { head.ap += d.ap; head.deals += d.deals; head.last = d.day; } else buckets.push({ ...d, last: d.day });
  }
  const avg = rollingAverage(buckets.map((b) => b.ap), weekly ? 4 : 7);
  const fmt = (k: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { ...o, timeZone: "UTC" }).format(at(k));
  return buckets.map((b, i) => ({
    key: b.day,
    label: weekly ? `Week of ${fmt(b.day, { month: "short", day: "numeric" })}` : fmt(b.day, { weekday: "short", month: "short", day: "numeric" }),
    short: fmt(b.day, { month: "numeric", day: "numeric" }),
    bar: b.ap, line: avg[i],
    note: `${b.deals} ${b.deals === 1 ? "deal" : "deals"}`,
  }));
}
