/**
 * Galaxy Dialer analytics (migration 20261210040000). Shapes returned by galaxy_dialer_analytics (owner) and
 * galaxy_my_dialer_stats (agent), plus the plain-words read of today that the owner page leads with.
 * Sam, 2026-12-09: "Break that down, why that happened, what occurred, what was different."
 */
export type DayRow = { d: string; dials: number; convos: number; talk_s: number; dialers: number; deals: number; ap: number };
export type Baseline = { dials: number; convos: number; dialers: number; deals: number; ap: number; talk_s: number; dials_sofar: number };
export type HourRow = { h: number; today: number; base: number };
export type AgentRow = {
  key: string; agent_id: string | null; name: string;
  dials: number; convos: number; talk_s: number; days_active: number; last_dial: string | null;
  dials_today: number; convos_today: number; deals: number; ap: number; deals_today: number;
  close_rate: number; convo_rate: number; ap_per_hour: number;
};
export type DialerAnalytics = {
  as_of: string; today: string; days: number;
  today_row: DayRow | null; baseline: Baseline; by_day: DayRow[]; hours: HourRow[]; agents: AgentRow[];
  sellers_not_dialing: { name: string; deals: number; ap: number }[];
  missing_today: string[];
  first_dial_today: string | null;
};
export type MyDialerStats =
  | { ok: false }
  | { ok: true; today: { dials: number; convos: number; talk_s: number; deals: number; ap: number };
      week: { dials: number; convos: number; talk_s: number; deals: number; ap: number; close_rate: number };
      rank_today: number | null; dialers_today: number | null };

export const ANALYTICS_KEY = ["galaxy-dialer", "analytics"];
export const MY_STATS_KEY = ["galaxy-dialer", "my-stats"];

export function money(n: number | null | undefined): string {
  const v = Math.round(Number(n ?? 0));
  return `$${v.toLocaleString("en-US")}`;
}
/** 7,345 s -> "2h 2m"; under an hour "47m". */
export function talkTime(seconds: number | null | undefined): string {
  const s = Math.max(0, Math.round(Number(seconds ?? 0)));
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
export function pct(n: number | null | undefined): string {
  return `${Math.round(Number(n ?? 0) * 100)}%`;
}
/** -37 for 63 against a normal 100. null when there is no normal to compare with. */
export function deltaPct(today: number, base: number): number | null {
  if (!base) return null;
  return Math.round(((today - base) / base) * 100);
}
export function hourLabel(h: number): string {
  const n = ((h + 11) % 12) + 1;
  return `${n}${h < 12 ? "a" : "p"}`;
}
/** "9:57 AM" in Phoenix time, from a timestamp. */
export function phoenixClock(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: "America/Phoenix" });
}
function phoenixHour(iso: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "numeric", hour12: false, timeZone: "America/Phoenix" }).formatToParts(new Date(iso));
  const h = Number(parts.find((p) => p.type === "hour")?.value ?? 0) % 24;
  const m = Number(parts.find((p) => p.type === "minute")?.value ?? 0);
  return h + m / 60;
}

export type TodayRead = { verdict: "ahead" | "on pace" | "behind" | "quiet"; headline: string; what: string[]; fix: string[] };

function names(list: string[], max = 6): string {
  if (list.length <= max) return list.join(", ");
  return `${list.slice(0, max).join(", ")} and ${list.length - max} more`;
}

/**
 * Today against a normal weekday, in sentences. Pure: the page and the tests both call it.
 * `baseline.dials_sofar` is what a normal day had done by this time, so the pace line is fair at 10 AM and at 5 PM.
 */
export function readToday(a: DialerAnalytics): TodayRead {
  const t = a.today_row ?? { d: a.today, dials: 0, convos: 0, talk_s: 0, dialers: 0, deals: 0, ap: 0 };
  const b = a.baseline;
  const what: string[] = [];
  const fix: string[] = [];
  if (t.dials === 0) {
    return {
      verdict: "quiet", headline: "Nobody has dialed yet today.",
      what: [b.dials ? `A normal day runs ${b.dials.toLocaleString()} dials from ${b.dialers} people.` : "There is no normal day to compare with yet."],
      fix: ["Get the first dial in before 7 AM. The good weeks started at 6.", a.missing_today.length ? `Call the regulars who are not on: ${names(a.missing_today)}.` : "Everyone who usually dials is accounted for."],
    };
  }
  const pace = b.dials_sofar > 0 ? t.dials / b.dials_sofar : 1;
  const verdict: TodayRead["verdict"] = pace >= 1.1 ? "ahead" : pace >= 0.85 ? "on pace" : "behind";
  const headline = verdict === "behind"
    ? `Behind. ${t.dials.toLocaleString()} dials so far against ${b.dials_sofar.toLocaleString()} by this time on a normal day.`
    : verdict === "ahead"
      ? `Ahead. ${t.dials.toLocaleString()} dials so far, a normal day had ${b.dials_sofar.toLocaleString()} by now.`
      : `On pace. ${t.dials.toLocaleString()} dials so far, a normal day had ${b.dials_sofar.toLocaleString()} by now.`;

  if (b.dialers && t.dialers < b.dialers) what.push(`${t.dialers} people dialing. A normal day has ${b.dialers}.`);
  if (a.first_dial_today) {
    const h = phoenixHour(a.first_dial_today);
    if (h >= 8) what.push(`First dial of the day at ${phoenixClock(a.first_dial_today)}. The good weeks were dialing by 6 to 7 AM.`);
  }
  if (a.missing_today.length) what.push(`Regulars not on the dialer today: ${names(a.missing_today)}.`);
  const convoRate = t.dials ? t.convos / t.dials : 0;
  const baseConvoRate = b.dials ? b.convos / b.dials : 0;
  if (baseConvoRate && convoRate < baseConvoRate * 0.7) what.push(`Only ${pct(convoRate)} of dials turned into a conversation. Normal is ${pct(baseConvoRate)}.`);
  what.push(`${t.deals} ${t.deals === 1 ? "deal" : "deals"} (${money(t.ap)}) so far. A full normal day closes ${b.deals} for ${money(b.ap)}.`);
  if (a.sellers_not_dialing.length) what.push(`Deals came from people who were not on the dialer: ${names(a.sellers_not_dialing.map((s) => s.name))}.`);
  const grinders = a.agents.filter((x) => x.dials_today >= 100 && x.deals_today === 0).map((x) => `${x.name} (${x.dials_today})`);
  if (grinders.length) what.push(`Dialed 100+ today with no deal yet: ${names(grinders, 5)}.`);

  if (verdict === "behind") {
    fix.push(a.missing_today.length ? `Get the missing regulars on the phones now: ${names(a.missing_today, 4)}.` : "Add dialers. Volume is the lever that moves first.");
    fix.push("Floor dials from 6 AM. Every hour before 10 is worth two after lunch.");
  }
  if (grinders.length) fix.push("Pair the 100-dial no-deal agents with a closer on their next live call (Bring in help on the call screen).");
  if (baseConvoRate && convoRate < baseConvoRate * 0.7) fix.push("Conversations are short or scarce: check the state being dialed and the time of day there.");
  if (fix.length === 0) fix.push("Keep the floor on. Nothing here needs fixing right now.");
  return { verdict, headline, what, fix };
}
