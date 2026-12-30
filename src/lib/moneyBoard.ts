/**
 * Money board math (2026-12-08). The server (galaxy_money_board) sends one line per day, kind, seller and
 * direct report; everything on the page (day, month, year, per hour, gross or after chargebacks) is a
 * different bucketing of those same lines, so every view adds up to the same money.
 *
 * Rates (per hour, pace, averages) follow three rules so they read the same on every tab (Sam, 2026-12-08:
 * "the per hour numbers ... don't make sense"): hours are full-time hours, 8 a day Monday to Friday; no hour
 * is ever counted before the agent's first day; and anything still in progress is rated on the last 30 days,
 * never on a handful of days stretched in a straight line.
 *
 * Dates are plain YYYY-MM-DD strings in the business time zone; all date math runs in UTC so a browser's own
 * zone can never move a deal to another day.
 *
 * Advance terms (Sam, 2026-12-09): a deal pays the up-front months when it posts ("direct", "override", "gap");
 * the months after that arrive one a month while the policy is shown in force ("direct_trail",
 * "override_trail"). The server sets the length; it is sent as advanceMonths to the owner's screens only and
 * agents are never shown it, so nothing agent-facing in this file or the board may state it.
 */

export type MoneyKind =
  | "direct" | "override" | "gap" | "direct_trail" | "override_trail"
  | "cb_direct" | "cb_override" | "referral" | "referral_pending" | "would_pay";

export interface MoneyRow {
  d: string; kind: MoneyKind; seller: string | null; via: string | null;
  n: number; ap: number; rate: number; amount: number;
}

export interface MoneyAgent {
  id: string; name: string | null; pct: number | null; pctUsed: number; provenance: string;
  ethosLevel: string | null; sheetLevel: string | null;
  licensed: boolean; ethosContract: boolean; referralLane: boolean; downline: number;
  /** Months paid up front. Only the owner's screens are sent it; null for every agent. */
  advanceMonths: number | null;
}

export interface MoneyRecent {
  d: string; kind: "direct" | "override"; seller: string | null; via: string | null;
  client: string | null; carrier: string | null; ap: number; rate: number; amount: number;
  state: "paid" | "pending" | "lost";
}

/**
 * Later months already due on policies with no carrier status either way. Never part of money earned.
 * Sent to the owner's screens only. seenInForce of seenKnown is how older policies that do have a status
 * turned out, the only measure there is of how many of these are likely still in force.
 */
export interface MoneyUnbacked {
  policies: number; month: number; year: number; seenInForce: number; seenKnown: number;
}

export interface MoneyBoardData {
  asOf: string; firstDay: string | null; viewingOther: boolean;
  agent: MoneyAgent; rows: MoneyRow[]; people: Record<string, string>; recent: MoneyRecent[];
  unbacked: MoneyUnbacked | null;
}

export type MoneyView = "hour" | "day" | "month" | "year";
export type MoneyMode = "gross" | "net";

export interface MoneyTotals {
  direct: number; override: number; referral: number; referralPending: number; wouldPay: number;
  chargebacks: number; gross: number; net: number; deals: number; ownAp: number; teamAp: number;
  /** The part of direct / override that is later-month money from earlier deals still in force. */
  directLater: number; overrideLater: number;
}

export interface MoneyPeriod { start: string; end: string; label: string; partial: boolean }
/** The money and the full-time hours a bucket's hourly rate is worked out from (see rateFor). */
export interface MoneyBucketRate { totals: MoneyTotals; hours: number }
export interface MoneyBucket extends MoneyPeriod { key: string; short: string; totals: MoneyTotals; future: boolean; rate: MoneyBucketRate }

export const WORK_HOURS_PER_DAY = 8;
/** How far back a "right now" rate looks. */
export const RATE_DAYS = 30;
/** Shown when a name cannot be resolved. Never a word: a word reads as a real person. Same mark as AGENT_NAME_FALLBACK. */
export const NO_NAME = "—";
const KINDS = new Set(["direct", "override", "gap", "direct_trail", "override_trail", "cb_direct", "cb_override", "referral", "referral_pending", "would_pay"]);
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const num = (v: unknown): number => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : 0;
};
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null;

/** Reads the RPC payload. Anything malformed is dropped line by line; a payload that is not ok returns null. */
export function parseMoneyBoard(raw: unknown): MoneyBoardData | null {
  const o = obj(raw);
  if (!o || o.ok !== true) return null;
  const asOf = str(o.as_of);
  const a = obj(o.agent);
  if (!asOf || !ISO.test(asOf) || !a) return null;
  const rows: MoneyRow[] = [];
  for (const r of Array.isArray(o.rows) ? o.rows : []) {
    if (!Array.isArray(r) || typeof r[0] !== "string" || !ISO.test(r[0]) || !KINDS.has(String(r[1]))) continue;
    rows.push({ d: r[0], kind: r[1] as MoneyKind, seller: str(r[2]), via: str(r[3]), n: num(r[4]), ap: num(r[5]), rate: num(r[6]), amount: num(r[7]) });
  }
  const people: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj(o.people) ?? {})) if (typeof v === "string") people[k] = v;
  const recent: MoneyRecent[] = [];
  for (const r of Array.isArray(o.recent) ? o.recent : []) {
    const x = obj(r);
    const d = x && str(x.d);
    if (!x || !d || !ISO.test(d) || (x.kind !== "direct" && x.kind !== "override")) continue;
    recent.push({
      d, kind: x.kind, seller: str(x.seller), via: str(x.via), client: str(x.client), carrier: str(x.carrier),
      ap: num(x.ap), rate: num(x.rate), amount: num(x.amount),
      state: x.state === "paid" || x.state === "lost" ? x.state : "pending",
    });
  }
  const first = str(o.first_day);
  const u = obj(o.unbacked);
  const unbacked: MoneyUnbacked | null = u && num(u.policies) > 0 && num(u.year) > 0
    ? { policies: num(u.policies), month: num(u.month), year: num(u.year), seenInForce: num(u.seen_in_force), seenKnown: num(u.seen_known) }
    : null;
  return {
    asOf, firstDay: first && ISO.test(first) ? first : null, viewingOther: o.viewing_other === true,
    agent: {
      id: String(a.id ?? ""), name: str(a.name), pct: a.pct === null || a.pct === undefined ? null : num(a.pct),
      pctUsed: num(a.pct_used) || 60, provenance: str(a.provenance) ?? "unknown",
      ethosLevel: str(a.ethos_level), sheetLevel: str(a.sheet_level),
      licensed: a.licensed === true, ethosContract: a.ethos_contract === true, referralLane: a.referral_lane === true,
      downline: num(a.downline),
      advanceMonths: typeof a.advance_months === "number" && a.advance_months > 0 && a.advance_months <= 12 ? a.advance_months : null,
    },
    rows, people, recent, unbacked,
  };
}

// ---------- full first year ----------
/** Lines priced at premium x rate on the server. Their full first year is premium x rate / 100. */
const PRICED: ReadonlySet<MoneyKind> = new Set<MoneyKind>(["direct", "override", "gap", "cb_direct", "cb_override", "would_pay"]);

/**
 * The same lines at the full first year (Sam, 2026-12-09: "publicly should show the full year, because that's
 * what they're gonna make", with the advance in smaller text under it). Every line the server prices is premium x
 * rate x the earner's advance months / 12, so its full year is premium x rate / 100, worked out here without ever
 * knowing the advance length. Later-month lines are dropped: they are part of that first year already. Referrals
 * ($100 a deal) are the same either way.
 */
export function fullYearRows(rows: readonly MoneyRow[]): MoneyRow[] {
  const out: MoneyRow[] = [];
  for (const r of rows) {
    if (r.kind === "direct_trail" || r.kind === "override_trail") continue;
    out.push(PRICED.has(r.kind) && r.ap > 0 && r.rate > 0 ? { ...r, amount: Math.round(r.ap * r.rate) / 100 } : r);
  }
  return out;
}
/** Full first year of one recent line: premium x rate. */
export const fullYearOf = (r: { ap: number; rate: number; amount: number }) => (r.ap > 0 && r.rate > 0 ? (r.ap * r.rate) / 100 : r.amount);
/** The small line under a full-year headline. Agents and anything shareable never see the advance length. */
export const advanceText = (amount: number, months?: number | null) => `${months ? `${months}-mo advance` : "Advance"} ${amount < 0 ? `-${usd(-amount)}` : usd(amount)}`;

// ---------- dates ----------
const toMs = (iso: string) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)));
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
export const addDays = (iso: string, days: number) => toIso(toMs(iso) + days * DAY_MS);
export const monthStart = (iso: string) => `${iso.slice(0, 7)}-01`;
export const yearStart = (iso: string) => `${iso.slice(0, 4)}-01-01`;
export function addMonths(iso: string, months: number): string {
  const y = Number(iso.slice(0, 4)); const m = Number(iso.slice(5, 7)) - 1 + months; const d = Number(iso.slice(8, 10));
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return toIso(Date.UTC(y, m, Math.min(d, last)));
}
export const monthEnd = (iso: string) => addDays(addMonths(monthStart(iso), 1), -1);
export type MoneyRange = "today" | "week" | "month" | "year";
/** First day of a range that ends today. Weeks start on Monday. */
export function rangeStart(range: MoneyRange, today: string): string {
  if (range === "today") return today;
  if (range === "month") return monthStart(today);
  if (range === "year") return yearStart(today);
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  return addDays(today, -((dow + 6) % 7));
}
export const yearEnd = (iso: string) => `${iso.slice(0, 4)}-12-31`;
const minIso = (a: string, b: string) => (a < b ? a : b);
const maxIso = (a: string, b: string) => (a > b ? a : b);

const FMT_DAY = new Intl.DateTimeFormat("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const FMT_DAY_SHORT = new Intl.DateTimeFormat("en-US", { month: "numeric", day: "numeric", timeZone: "UTC" });
const FMT_MONTH = new Intl.DateTimeFormat("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
const FMT_MONTH_SHORT = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
const FMT_MONTH_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const at = (iso: string) => new Date(toMs(iso));

/** Mon-Fri days in the closed range. */
export function workDays(start: string, end: string): number {
  if (end < start) return 0;
  const total = Math.round((toMs(end) - toMs(start)) / DAY_MS) + 1;
  const weeks = Math.floor(total / 7);
  let days = weeks * 5;
  let dow = at(start).getUTCDay();
  for (let i = 0; i < total % 7; i += 1) { if (dow !== 0 && dow !== 6) days += 1; dow = (dow + 1) % 7; }
  return days;
}
export const workHours = (start: string, end: string) => workDays(start, end) * WORK_HOURS_PER_DAY;
/** A range never opens before the agent's first money line: nobody worked an hour before they started. */
const startedAt = (start: string, firstDay?: string | null) => (firstDay && firstDay > start ? firstDay : start);
/**
 * Dollars per full-time hour (8-hour days, Monday to Friday), counted from the agent's first day when the range
 * opens before it. A range with no work days uses one day.
 */
export const perHour = (amount: number, start: string, end: string, firstDay?: string | null) =>
  amount / Math.max(workHours(startedAt(start, firstDay), end), WORK_HOURS_PER_DAY);

// ---------- totals ----------
export const EMPTY_TOTALS: MoneyTotals = {
  direct: 0, override: 0, referral: 0, referralPending: 0, wouldPay: 0, chargebacks: 0, gross: 0, net: 0, deals: 0, ownAp: 0, teamAp: 0,
  directLater: 0, overrideLater: 0,
};

function add(t: MoneyTotals, r: MoneyRow) {
  switch (r.kind) {
    case "direct": t.direct += r.amount; t.deals += r.n; t.ownAp += r.ap; break;
    case "override": t.override += r.amount; t.teamAp += r.ap; break;
    case "gap": t.override += r.amount; t.teamAp += r.ap; break;
    // Later months of a deal already counted: money only, never a second deal or its premium again.
    case "direct_trail": t.direct += r.amount; t.directLater += r.amount; break;
    case "override_trail": t.override += r.amount; t.overrideLater += r.amount; break;
    case "cb_direct": case "cb_override": t.chargebacks += r.amount; break;
    case "referral": t.referral += r.amount; t.deals += r.n; t.ownAp += r.ap; break;
    case "referral_pending": t.referralPending += r.amount; t.deals += r.n; t.ownAp += r.ap; break;
    case "would_pay": t.wouldPay += r.amount; break;
  }
}
function finish(t: MoneyTotals): MoneyTotals {
  // A referral still waiting on its payout counts the way a pending policy counts for a licensed agent:
  // it is on the board now, and the paid / pending split is shown beside it.
  t.gross = t.direct + t.override + t.referral + t.referralPending;
  t.net = t.gross - t.chargebacks;
  return t;
}

export function totalsBetween(rows: readonly MoneyRow[], start: string, end: string): MoneyTotals {
  const t = { ...EMPTY_TOTALS };
  for (const r of rows) if (r.d >= start && r.d <= end) add(t, r);
  return finish(t);
}
export const amountOf = (t: MoneyTotals, mode: MoneyMode) => (mode === "net" ? t.net : t.gross);

// ---------- periods ----------
/** The period a view shows for an anchor day. A period that runs past today stops at today (partial). */
export function periodFor(view: MoneyView, anchor: string, asOf: string): MoneyPeriod {
  if (view === "day") return { start: anchor, end: anchor, label: anchor === asOf ? "Today" : FMT_DAY.format(at(anchor)), partial: false };
  if (view === "year") {
    const end = minIso(yearEnd(anchor), asOf);
    return { start: yearStart(anchor), end, label: anchor.slice(0, 4), partial: end !== yearEnd(anchor) };
  }
  const end = minIso(monthEnd(anchor), asOf);
  return { start: monthStart(anchor), end, label: FMT_MONTH.format(at(anchor)), partial: end !== monthEnd(anchor) };
}

/**
 * The period to compare against. A partial month or year compares to the same number of days into the one
 * before it (month to date against last month to the same date), so a half-finished month is never judged
 * against a whole one.
 */
export function priorPeriod(view: MoneyView, period: MoneyPeriod): MoneyPeriod {
  if (view === "day") { const d = addDays(period.start, -1); return { start: d, end: d, label: FMT_DAY.format(at(d)), partial: false }; }
  if (view === "year") {
    const start = `${Number(period.start.slice(0, 4)) - 1}-01-01`;
    const end = period.partial ? minIso(addMonths(period.end, -12), yearEnd(start)) : yearEnd(start);
    return { start, end, label: start.slice(0, 4), partial: period.partial };
  }
  const start = addMonths(period.start, -1);
  const span = Math.round((toMs(period.end) - toMs(period.start)) / DAY_MS);
  const end = period.partial ? minIso(addDays(start, span), monthEnd(start)) : monthEnd(start);
  return { start, end, label: FMT_MONTH.format(at(start)), partial: period.partial };
}

/** Moves the anchor one period back or forward, never past today and never before the first line. */
export function shiftAnchor(view: MoneyView, anchor: string, delta: number, asOf: string, firstDay: string | null): string {
  const next = view === "day" ? addDays(anchor, delta) : view === "year" ? addMonths(anchor, delta * 12) : addMonths(anchor, delta);
  const floor = firstDay ?? addMonths(asOf, -24);
  if (view === "day") return maxIso(minIso(next, asOf), floor);
  const start = view === "year" ? yearStart(next) : monthStart(next);
  if (start > asOf) return anchor;
  const end = view === "year" ? yearEnd(next) : monthEnd(next);
  if (end < floor) return anchor;
  return minIso(next, asOf);
}
export function canShift(view: MoneyView, anchor: string, delta: number, asOf: string, firstDay: string | null): boolean {
  const next = shiftAnchor(view, anchor, delta, asOf, firstDay);
  return periodFor(view, next, asOf).start !== periodFor(view, anchor, asOf).start;
}

// ---------- chart series ----------
/** Day view: 30 days ending at the anchor. Month and hour views: 12 months ending at the anchor. Year: Jan-Dec. */
export function seriesFor(rows: readonly MoneyRow[], view: MoneyView, anchor: string, asOf: string, firstDay?: string | null): MoneyBucket[] {
  const spans: Array<{ start: string; end: string; label: string; short: string; future: boolean; partial: boolean }> = [];
  if (view === "day") {
    for (let i = 29; i >= 0; i -= 1) {
      const d = addDays(anchor, -i);
      spans.push({ start: d, end: d, label: FMT_DAY.format(at(d)), short: FMT_DAY_SHORT.format(at(d)), future: false, partial: false });
    }
  } else {
    const first = view === "year" ? yearStart(anchor) : addMonths(monthStart(anchor), -11);
    for (let i = 0; i < 12; i += 1) {
      const s = addMonths(first, i);
      const e = minIso(monthEnd(s), asOf);
      spans.push({ start: s, end: e, label: FMT_MONTH.format(at(s)), short: FMT_MONTH_SHORT.format(at(s)), future: s > asOf, partial: e !== monthEnd(s) });
    }
  }
  const buckets: MoneyBucket[] = spans.map((s) => ({ ...s, key: s.start, totals: { ...EMPTY_TOTALS }, rate: { totals: EMPTY_TOTALS, hours: WORK_HOURS_PER_DAY } }));
  const lo = buckets[0].start; const hi = buckets[buckets.length - 1].end;
  if (view === "day") {
    const index = new Map(buckets.map((b, i) => [b.start, i]));
    for (const r of rows) { const i = index.get(r.d); if (i !== undefined) add(buckets[i].totals, r); }
  } else {
    const index = new Map(buckets.map((b, i) => [b.start.slice(0, 7), i]));
    for (const r of rows) {
      if (r.d < lo || r.d > hi) continue;
      const i = index.get(r.d.slice(0, 7));
      if (i !== undefined) add(buckets[i].totals, r);
    }
  }
  for (const b of buckets) {
    finish(b.totals);
    if (b.future) continue;
    // The month in progress is rated on the 30 days ending today, the same window the headline rate uses.
    const rolling = view !== "day" && b.partial;
    const from = startedAt(rolling ? addDays(b.end, 1 - RATE_DAYS) : b.start, firstDay);
    b.rate = { totals: rolling ? totalsBetween(rows, from, b.end) : b.totals, hours: Math.max(workHours(from, b.end), WORK_HOURS_PER_DAY) };
  }
  return buckets;
}

/** What the chart plots for a bucket: dollars, or dollars per full-time hour in the hour view. */
export function bucketValue(b: MoneyBucket, view: MoneyView, mode: MoneyMode): number {
  return view === "hour" ? amountOf(b.rate.totals, mode) / b.rate.hours : amountOf(b.totals, mode);
}

export interface MoneyRate {
  /** Dollars per full-time hour. */
  value: number; amount: number; hours: number; days: number; start: string; end: string;
  /** "last 30 days", "November 2026", "since Aug 23": what the rate covers, for the small print. */
  label: string;
  /** The same, as it reads inside a sentence: "in the last 30 days", "in November 2026". */
  phrase: string;
}

/**
 * The hourly rate that goes with a period. One clock on every tab: 8-hour days, Monday to Friday, never an hour
 * before the agent's first day. A finished month or year is its own money over its own hours. A single day, or
 * the month in progress, is rated on the 30 days ending there (one deal on the 1st is not an hourly wage); the
 * year in progress is the year so far.
 */
export function rateFor(rows: readonly MoneyRow[], view: MoneyView, period: MoneyPeriod, asOf: string, firstDay: string | null, mode: MoneyMode): MoneyRate {
  const rolling = view === "day" || (view !== "year" && period.partial);
  const end = period.end;
  const start = startedAt(rolling ? addDays(end, 1 - RATE_DAYS) : period.start, firstDay);
  let label = period.label; let phrase = `in ${period.label}`;
  if (rolling) {
    label = end === asOf ? `last ${RATE_DAYS} days` : `${RATE_DAYS} days to ${FMT_MONTH_DAY.format(at(end))}`;
    phrase = `in the ${label}`;
  } else if (period.partial) {
    const late = start > period.start;
    label = late ? `since ${FMT_MONTH_DAY.format(at(start))}` : `${period.label} so far`;
    phrase = late ? label : `in ${label}`;
  }
  const amount = amountOf(totalsBetween(rows, start, end), mode);
  const days = Math.max(workDays(start, end), 1);
  return { value: amount / (days * WORK_HOURS_PER_DAY), amount, hours: days * WORK_HOURS_PER_DAY, days, start, end, label, phrase };
}

export interface MoneyAverage { label: string; value: number; basis: string }

/**
 * The average that goes with a view. Months and hours average the finished months on the chart that the agent
 * was here for from the first week (the month in progress, or the half month they started in, would drag it
 * down); days average every calendar day on the chart.
 */
export function averageFor(buckets: readonly MoneyBucket[], view: MoneyView, mode: MoneyMode, firstDay: string | null): MoneyAverage {
  const live = buckets.filter((b) => !b.future && (!firstDay || b.end >= firstDay));
  if (view === "day") {
    const sum = live.reduce((s, b) => s + amountOf(b.totals, mode), 0);
    return { label: "Daily average", value: live.length ? sum / live.length : 0, basis: `last ${live.length} days` };
  }
  const done = live.filter((b) => !b.partial);
  const whole = done.filter((b) => !firstDay || firstDay < addDays(b.start, 7));
  const pool = whole.length ? whole : done.length ? done : live;
  const basis = `${pool.length} ${whole.length ? "full " : ""}${pool.length === 1 ? "month" : "months"}`;
  if (view === "hour") {
    const sum = pool.reduce((s, b) => s + amountOf(b.rate.totals, mode), 0);
    const hours = pool.reduce((s, b) => s + b.rate.hours, 0);
    return { label: "Average per hour", value: hours ? sum / hours : 0, basis };
  }
  const sum = pool.reduce((s, b) => s + amountOf(b.totals, mode), 0);
  return { label: "Monthly average", value: pool.length ? sum / pool.length : 0, basis };
}

/**
 * Where a period in progress is heading: what is already in, plus the work days left at the pace of the last
 * 30 days. (A straight line from the days so far turns one good first week into a month nobody will have.)
 */
export function paceFor(rows: readonly MoneyRow[], view: MoneyView, period: MoneyPeriod, firstDay: string | null, mode: MoneyMode): number | null {
  if (!period.partial || view === "day") return null;
  const fullEnd = view === "year" ? yearEnd(period.start) : monthEnd(period.start);
  const from = startedAt(addDays(period.end, 1 - RATE_DAYS), firstDay);
  const recent = amountOf(totalsBetween(rows, from, period.end), mode);
  const left = workDays(addDays(period.end, 1), fullEnd);
  return amountOf(totalsBetween(rows, period.start, period.end), mode) + left * (recent / Math.max(workDays(from, period.end), 1));
}

export const changePct = (now: number, before: number): number | null => (before > 0 ? (now - before) / before : null);
/**
 * How a figure compares with the one before it. A percent while a percent still says something; dollars once it
 * would not (up from nothing, or more than three times over: "+758%" reads as a mistake, "+$56,628" does not).
 * null when there is nothing on either side.
 */
export function changeText(now: number, before: number, unit = ""): string | null {
  const diff = now - before;
  if (Math.round(now) === 0 && Math.round(before) === 0) return null;
  const pct = changePct(now, before);
  if (pct !== null && Math.abs(pct) <= 3) return pctText(pct);
  return `${diff >= 0 ? "+" : "-"}${usd(Math.abs(diff))}${unit}`;
}

// ---------- pace ----------
export interface MoneyPacePoint {
  d: string; day: number;
  /** Money in so far this month, through this day. null after today. */
  actual: number | null;
  /** Where the month is heading: today's total, then every work day left at the recent pace. null before today. */
  projected: number | null;
  /** Last month's running total on the same day of the month. null past the end of a shorter month. */
  before: number | null;
}
export interface MoneyPace {
  asOf: string; monthLabel: string; monthShort: string; lastMonthLabel: string; lastMonthShort: string; yearLabel: string;
  /** In so far this month and this year. */
  soFar: number; yearSoFar: number;
  /** Where this month and this year finish at the recent pace. month is the same figure paceFor gives. */
  month: number; year: number;
  /** The next twelve months at the same pace. */
  nextYear: number;
  /** Dollars per work day over the last 30 days, and what that covers. */
  perWorkDay: number; rateDays: number; workDaysLeft: number;
  /** The whole of last month, and last month through the same day. */
  lastMonth: number; lastMonthToDate: number;
  /** This month's finish, split the way the board splits money. own + override - chargebacks (net only) = month. */
  parts: { own: number; override: number; chargebacks: number };
  points: MoneyPacePoint[];
}

/**
 * The month in progress as a running total, day by day, with where it finishes: what is already in, plus every
 * work day left at the pace of the last 30 days (the rule paceFor uses, so the two never disagree).
 */
export function paceSeries(rows: readonly MoneyRow[], asOf: string, firstDay: string | null, mode: MoneyMode): MoneyPace {
  const start = monthStart(asOf); const end = monthEnd(asOf);
  const lastStart = addMonths(start, -1); const lastEnd = monthEnd(lastStart);
  const from = startedAt(addDays(asOf, 1 - RATE_DAYS), firstDay);
  const rateDays = Math.max(workDays(from, asOf), 1);
  const recent = totalsBetween(rows, from, asOf);
  const perWorkDay = amountOf(recent, mode) / rateDays;
  const left = (to: string) => workDays(addDays(asOf, 1), to);

  const byDay = new Map<string, MoneyTotals>();
  for (const r of rows) {
    if (r.d < lastStart || r.d > asOf) continue;
    let t = byDay.get(r.d);
    if (!t) { t = { ...EMPTY_TOTALS }; byDay.set(r.d, t); }
    add(t, r);
  }
  const on = (d: string) => { const t = byDay.get(d); return t ? amountOf(finish(t), mode) : 0; };

  const now = totalsBetween(rows, start, asOf);
  const soFar = amountOf(now, mode);
  const days = Math.round((toMs(end) - toMs(start)) / DAY_MS) + 1;
  const points: MoneyPacePoint[] = [];
  let running = 0; let runningBefore = 0; let lastMonthToDate = 0;
  for (let i = 0; i < days; i += 1) {
    const d = addDays(start, i); const b = addDays(lastStart, i);
    if (d <= asOf) running += on(d);
    if (b <= lastEnd) runningBefore += on(b);
    if (d === asOf) lastMonthToDate = runningBefore;
    points.push({
      d, day: i + 1,
      actual: d <= asOf ? running : null,
      projected: d >= asOf ? soFar + left(d) * perWorkDay : null,
      before: b <= lastEnd ? runningBefore : null,
    });
  }
  const yearSoFar = amountOf(totalsBetween(rows, yearStart(asOf), asOf), mode);
  const own = (t: MoneyTotals) => t.direct + t.referral + t.referralPending;
  const lane = (pick: (t: MoneyTotals) => number) => pick(now) + left(end) * (pick(recent) / rateDays);
  return {
    asOf, monthLabel: FMT_MONTH.format(at(start)), monthShort: FMT_MONTH_SHORT.format(at(start)),
    lastMonthLabel: FMT_MONTH.format(at(lastStart)), lastMonthShort: FMT_MONTH_SHORT.format(at(lastStart)), yearLabel: asOf.slice(0, 4),
    soFar, yearSoFar,
    month: soFar + left(end) * perWorkDay,
    year: yearSoFar + left(yearEnd(asOf)) * perWorkDay,
    nextYear: perWorkDay * left(addDays(asOf, 365)),
    perWorkDay, rateDays, workDaysLeft: left(end),
    lastMonth: amountOf(totalsBetween(rows, lastStart, lastEnd), mode), lastMonthToDate,
    parts: { own: lane(own), override: lane((t) => t.override), chargebacks: mode === "net" ? lane((t) => t.chargebacks) : 0 },
    points,
  };
}

// ---------- overrides ----------
export interface OverrideLine {
  id: string; name: string; amount: number; ap: number; deals: number; spread: number; lost: number;
  /** The part of amount that is later-month money from earlier deals. */
  later: number;
  /** Credited across a partner agency, not through one of the earner's own direct reports. */
  partner: boolean;
}

/** Override money in a range, grouped by the direct report it comes through. */
export function overridesByReport(rows: readonly MoneyRow[], start: string, end: string, people: Record<string, string>): OverrideLine[] {
  const by = new Map<string, OverrideLine>();
  for (const r of rows) {
    if (r.d < start || r.d > end) continue;
    if (r.kind !== "override" && r.kind !== "gap" && r.kind !== "override_trail" && r.kind !== "cb_override") continue;
    const id = r.via ?? "unknown";
    const line = by.get(id) ?? { id, name: people[id] ?? (r.kind === "gap" ? "Partner agency" : NO_NAME), amount: 0, ap: 0, deals: 0, spread: 0, lost: 0, later: 0, partner: false };
    if (r.kind === "cb_override") line.lost += r.amount;
    else if (r.kind === "override_trail") { line.amount += r.amount; line.later += r.amount; line.spread = Math.max(line.spread, r.rate); }
    else { line.amount += r.amount; line.ap += r.ap; line.deals += r.n; line.spread = Math.max(line.spread, r.rate); if (r.kind === "gap") line.partner = true; }
    by.set(id, line);
  }
  return [...by.values()].filter((l) => l.amount > 0 || l.lost > 0).sort((a, b) => b.amount - a.amount);
}

/** The sellers whose production paid the most override in a range. */
export function overridesBySeller(rows: readonly MoneyRow[], start: string, end: string, people: Record<string, string>): OverrideLine[] {
  const by = new Map<string, OverrideLine>();
  for (const r of rows) {
    if (r.d < start || r.d > end || (r.kind !== "override" && r.kind !== "override_trail") || !r.seller) continue;
    const line = by.get(r.seller) ?? { id: r.seller, name: people[r.seller] ?? NO_NAME, amount: 0, ap: 0, deals: 0, spread: 0, lost: 0, later: 0, partner: false };
    line.amount += r.amount; line.spread = Math.max(line.spread, r.rate);
    if (r.kind === "override_trail") line.later += r.amount; else { line.ap += r.ap; line.deals += r.n; }
    by.set(r.seller, line);
  }
  return [...by.values()].sort((a, b) => b.amount - a.amount);
}

// ---------- formatting ----------
const USD0 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const USD2 = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const usd = (n: number) => USD0.format(Math.round(n));
export const usdCents = (n: number) => USD2.format(n);
/** $1.2M, $48.3K, $950: for axis ticks and tight tiles. */
export function usdCompact(n: number): string {
  const a = Math.abs(n); const sign = n < 0 ? "-" : "";
  if (a >= 1_000_000) return `${sign}$${(a / 1_000_000).toFixed(a >= 10_000_000 ? 0 : 1)}M`;
  if (a >= 10_000) return `${sign}$${(a / 1_000).toFixed(a >= 100_000 ? 0 : 1)}K`;
  return `${sign}$${Math.round(a).toLocaleString("en-US")}`;
}
export const pctText = (p: number | null) => (p === null ? "new" : `${p >= 0 ? "+" : ""}${Math.round(p * 100)}%`);
/** "Jordan M." : enough to recognise a client, nothing a screenshot should not carry. */
export function shortClient(name: string | null): string {
  const parts = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "Client";
  return parts.length === 1 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`;
}
export const shortDay = (iso: string) => FMT_DAY_SHORT.format(at(iso));
export const longDay = (iso: string) => FMT_DAY.format(at(iso));
