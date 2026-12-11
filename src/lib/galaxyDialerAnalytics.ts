import { SOLD_CHECK_SECONDS } from "@/lib/galaxyDialer";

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

/**
 * Sold on the dialer, as the owner sees it (Sam 12-10: "look for deals ... if I wasn't there it would've went to a whole
 * different carrier"). One row per Sold: the deal posted for it, or what Ethos shows when none was.
 */
export type OwnerDialerSale = {
  id: string; sold_at: string; agent: string; client: string; state: string | null; campaign: string | null;
  talk_seconds: number | null;
  deal: { id: string; posted_by: string | null; carrier: string | null; monthly: number | null; annual: number | null;
          posted_at: string | null; partner: string | null; partner_portal: boolean | null } | null;
  dismissed: "not_a_sale" | "posted" | null;
  ethos: { code_holder: string | null; bucket: string | null; monthly: number | null; on_site: boolean } | null;
};
export type OwnerDialerSales = { days: number; sales: OwnerDialerSale[] };
export const OWNER_SALES_KEY = ["galaxy-dialer", "owner-sales"];


const ETHOS_WORDS: Record<string, string> = {
  started: "application started, not submitted",
  pending: "submitted, pending",
  active: "in force",
  claim: "in force",
  lapsed: "lapsed",
  cancelled: "cancelled",
  declined: "declined",
};

/** "0:09" */
const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

/** Where this Sold stands, in one line: posted (carrier, price, whose portal), or not, and what Ethos says. */
export function saleStanding(s: OwnerDialerSale): { tone: "posted" | "open" | "slip" | "closed"; text: string } {
  const d = s.deal;
  if (d) {
    const parts = ["Posted", d.carrier ?? "carrier not set"];
    if (d.monthly) parts.push(`${money(d.monthly)} a month (${money(d.annual)} a year)`);
    if (d.partner) parts.push(d.partner_portal ? `through ${d.partner}'s portal` : `split with ${d.partner}`);
    if (d.posted_by && d.posted_by !== s.agent) parts.push(`posted by ${d.posted_by}`);
    return { tone: "posted", text: parts.join(" · ") };
  }
  if (s.dismissed === "not_a_sale") return { tone: "closed", text: `${s.agent.split(" ")[0]} says it was not a sale` };
  if (s.dismissed === "posted") return { tone: "closed", text: "Posted from the call screen under a different name or number" };
  if (s.ethos) {
    const words = ETHOS_WORDS[s.ethos.bucket ?? ""] ?? (s.ethos.bucket || "on file");
    return { tone: "open", text: `Not posted · Ethos: ${words}, under ${s.ethos.code_holder ?? "an unknown"}'s code` };
  }
  if (s.talk_seconds !== null && s.talk_seconds < SOLD_CHECK_SECONDS) {
    return { tone: "slip", text: `Not posted · ${clock(s.talk_seconds)} call, likely a slip` };
  }
  return { tone: "open", text: "Not posted · nothing in Ethos: another carrier, not written yet, or a slip" };
}

/** "3 sold · 1 posted · 2 not posted" */
export function salesSummary(sales: OwnerDialerSale[]): string {
  const posted = sales.filter((s) => s.deal || s.dismissed === "posted").length;
  const slips = sales.filter((s) => !s.deal && s.dismissed === "not_a_sale").length;
  const open = sales.length - posted - slips;
  const parts = [`${sales.length} sold`, `${posted} posted`];
  if (open) parts.push(`${open} not posted`);
  if (slips) parts.push(`${slips} not a sale`);
  return parts.join(" · ");
}
