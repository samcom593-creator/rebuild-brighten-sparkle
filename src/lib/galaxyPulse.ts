/**
 * Agency pulse (Sam, 2026-12-08): the 14-day production line that moves like a market, so growth is felt, not read.
 * Pure helpers here; the component only draws and plays.
 */
export type PulseDay = { d: string; ap: number; deals: number; wd: boolean };
export type PulseData = {
  ok: boolean; today: string; goal: number; days: PulseDay[];
  today_ap: number; yesterday_ap: number; best_ap: number; best_day: string | null; weekday_avg_ap: number; goal_streak_days: number;
};

export function readPulse(raw: unknown): PulseData | null {
  const r = raw as Partial<PulseData> | null;
  if (!r || r.ok !== true || !Array.isArray(r.days)) return null;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : Number(v) || 0);
  return {
    ok: true, today: String(r.today ?? ""), goal: n(r.goal) || 30000,
    days: r.days.map((x) => ({ d: String((x as PulseDay).d), ap: n((x as PulseDay).ap), deals: n((x as PulseDay).deals), wd: Boolean((x as PulseDay).wd) })),
    today_ap: n(r.today_ap), yesterday_ap: n(r.yesterday_ap), best_ap: n(r.best_ap), best_day: r.best_day ? String(r.best_day) : null,
    weekday_avg_ap: n(r.weekday_avg_ap), goal_streak_days: Math.max(0, Math.trunc(n(r.goal_streak_days))),
  };
}

/** Fraction of the Eastern selling day (8 a.m. to 8 p.m.) that has passed, clamped to [0.05, 1]. */
export function sellingDayElapsed(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hour12: false }).formatToParts(now);
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return Math.min(1, Math.max(0.05, (h + m / 60 - 8) / 12));
}

/** Today's pace against the weekday average at this hour: +0.25 = running a quarter ahead. Null without a baseline. */
export function pace(data: Pick<PulseData, "today_ap" | "weekday_avg_ap">, now: Date = new Date()): number | null {
  if (data.weekday_avg_ap <= 0) return null;
  const expected = data.weekday_avg_ap * sellingDayElapsed(now);
  return expected > 0 ? data.today_ap / expected - 1 : null;
}

export type PulseSignal = "none" | "up" | "passed_yesterday" | "best_in_window" | "goal";

/** What just happened between two polls, strongest first. The sound and the flash follow it. */
export function pulseSignal(prev: PulseData | null, next: PulseData): PulseSignal {
  if (!prev || prev.today !== next.today) return "none";
  if (next.today_ap <= prev.today_ap) return "none";
  if (prev.today_ap < next.goal && next.today_ap >= next.goal) return "goal";
  if (next.best_ap > 0 && prev.today_ap <= next.best_ap && next.today_ap > next.best_ap) return "best_in_window";
  if (prev.today_ap <= next.yesterday_ap && next.today_ap > next.yesterday_ap) return "passed_yesterday";
  return "up";
}

export function compactMoney(v: number): string {
  if (Math.abs(v) >= 1000) return `$${(v / 1000).toFixed(v >= 100000 ? 0 : 1)}K`;
  return `$${Math.round(v).toLocaleString("en-US")}`;
}

/** SVG path points for the 14-day line in a width x height box (today included). */
export function linePoints(days: PulseDay[], width: number, height: number, pad = 4): Array<[number, number]> {
  if (!days.length) return [];
  const max = Math.max(1, ...days.map((d) => d.ap));
  const stepX = days.length > 1 ? (width - pad * 2) / (days.length - 1) : 0;
  return days.map((d, i) => [pad + i * stepX, height - pad - (d.ap / max) * (height - pad * 2)]);
}
