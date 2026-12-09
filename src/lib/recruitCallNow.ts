import { isDialablePhone } from "@/lib/phone";
import {
  isOpen,
  phoenixDayBounds,
  type ContactChannel,
  type ContactOutcome,
  type WorklistRow,
} from "@/lib/recruitingQueues";

/**
 * Call now (2026-12-09). One recruit on screen, one tap to mark the call, next person.
 *
 * Why: on 2026-12-09 the call list held 713 open applicants and not one had an outcome
 * recorded through record_recruiting_outcome(). Recording one took an outcome, a channel,
 * a next step and a date. This module turns each tap into that full record, so marking a
 * call costs one tap and nobody is left unmarked.
 *
 * Everything here is pure: the order of the queue, the counts on the scoreboard and the
 * plan each tap writes. The page (src/pages/RecruitCallNow.tsx) only renders it and sends
 * the plan through the same record_recruiting_outcome() the call list uses.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;

/** Unlicensed applicants this recent are still warm: they go ahead of older follow-ups. */
export const FRESH_DAYS = 14;
/** Calls marked in a day that fills the ring. */
export const DAILY_MARK_TARGET = 30;
/** New agents in a month that fills the goal bar. */
export const MONTHLY_AGENT_GOAL = 30;
/** No dialing before 8 AM or from 9 PM in the person's own time zone. */
export const CALL_WINDOW = { startHour: 8, endHour: 21 } as const;

export const CALL_TIERS = [
  "pinned",
  "callback_due",
  "licensed_new",
  "pending_new",
  "fresh_unlicensed",
  "followup_due",
  "older_unlicensed",
] as const;
export type CallTier = (typeof CALL_TIERS)[number];

export const TIER_LABEL: Record<CallTier, string> = {
  pinned: "Opened from an alert",
  callback_due: "They asked for this call",
  licensed_new: "Licensed · nobody has called",
  pending_new: "Licence pending · nobody has called",
  fresh_unlicensed: "New · nobody has called",
  followup_due: "Follow-up due",
  older_unlicensed: "Older · never marked",
};

export interface CallQueueItem {
  row: WorklistRow;
  tier: CallTier;
  /** False when it is before 8 AM or after 9 PM where the person lives. */
  inWindow: boolean;
}

/** The main time zone of each state. Good enough to avoid a 6 AM call; never stored. */
const STATE_ZONE: Record<string, string> = {
  AL: "America/Chicago", AK: "America/Anchorage", AZ: "America/Phoenix", AR: "America/Chicago",
  CA: "America/Los_Angeles", CO: "America/Denver", CT: "America/New_York", DE: "America/New_York",
  DC: "America/New_York", FL: "America/New_York", GA: "America/New_York", HI: "Pacific/Honolulu",
  ID: "America/Boise", IL: "America/Chicago", IN: "America/Indiana/Indianapolis", IA: "America/Chicago",
  KS: "America/Chicago", KY: "America/New_York", LA: "America/Chicago", ME: "America/New_York",
  MD: "America/New_York", MA: "America/New_York", MI: "America/Detroit", MN: "America/Chicago",
  MS: "America/Chicago", MO: "America/Chicago", MT: "America/Denver", NE: "America/Chicago",
  NV: "America/Los_Angeles", NH: "America/New_York", NJ: "America/New_York", NM: "America/Denver",
  NY: "America/New_York", NC: "America/New_York", ND: "America/Chicago", OH: "America/New_York",
  OK: "America/Chicago", OR: "America/Los_Angeles", PA: "America/New_York", PR: "America/Puerto_Rico",
  RI: "America/New_York", SC: "America/New_York", SD: "America/Chicago", TN: "America/Chicago",
  TX: "America/Chicago", UT: "America/Denver", VT: "America/New_York", VA: "America/New_York",
  WA: "America/Los_Angeles", WV: "America/New_York", WI: "America/Chicago", WY: "America/Denver",
};

const STATE_NAME_TO_CODE: Record<string, string> = {
  alabama: "AL", alaska: "AK", arizona: "AZ", arkansas: "AR", california: "CA", colorado: "CO",
  connecticut: "CT", delaware: "DE", "district of columbia": "DC", florida: "FL", georgia: "GA",
  hawaii: "HI", idaho: "ID", illinois: "IL", indiana: "IN", iowa: "IA", kansas: "KS", kentucky: "KY",
  louisiana: "LA", maine: "ME", maryland: "MD", massachusetts: "MA", michigan: "MI", minnesota: "MN",
  mississippi: "MS", missouri: "MO", montana: "MT", nebraska: "NE", nevada: "NV", "new hampshire": "NH",
  "new jersey": "NJ", "new mexico": "NM", "new york": "NY", "north carolina": "NC", "north dakota": "ND",
  ohio: "OH", oklahoma: "OK", oregon: "OR", pennsylvania: "PA", "puerto rico": "PR", "rhode island": "RI",
  "south carolina": "SC", "south dakota": "SD", tennessee: "TN", texas: "TX", utah: "UT", vermont: "VT",
  virginia: "VA", washington: "WA", "west virginia": "WV", wisconsin: "WI", wyoming: "WY",
};

/** The zone to read the person's clock in: the stored one, else their state's main zone. */
export function zoneFor(row: Pick<WorklistRow, "time_zone" | "state">): string | null {
  if (row.time_zone?.trim()) return row.time_zone.trim();
  const raw = (row.state ?? "").trim();
  if (!raw) return null;
  const code = raw.length === 2 ? raw.toUpperCase() : STATE_NAME_TO_CODE[raw.toLowerCase()];
  return (code && STATE_ZONE[code]) || null;
}

/** Hour of the day (0 to 23) in a zone, or null when the zone cannot be read. */
export function hourInZone(zone: string | null, now: Date): number | null {
  if (!zone) return null;
  try {
    const hour = Number(new Intl.DateTimeFormat("en-US", { hour: "numeric", hourCycle: "h23", timeZone: zone }).format(now));
    return Number.isFinite(hour) ? hour : null;
  } catch (error) {
    // empty-catch-allow: an unreadable zone means "time unknown", never a wrong time
    void error;
    return null;
  }
}

/** "2:14 PM" where the person lives, or null when their zone is unknown. */
export function localClock(row: Pick<WorklistRow, "time_zone" | "state">, now: Date): string | null {
  const zone = zoneFor(row);
  if (!zone) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: zone }).format(now);
  } catch (error) {
    // empty-catch-allow: same rule as hourInZone
    void error;
    return null;
  }
}

/** Inside calling hours where the person lives. An unknown zone does not block a call. */
export function inCallWindow(row: Pick<WorklistRow, "time_zone" | "state">, now: Date): boolean {
  const hour = hourInZone(zoneFor(row), now);
  if (hour === null) return true;
  return hour >= CALL_WINDOW.startHour && hour < CALL_WINDOW.endHour;
}

function parseMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const ms = new Date(value).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/** When the planned next step (or the check-back date) comes due. */
function dueMs(row: WorklistRow): number | null {
  return parseMs(row.next_action_due_at) ?? parseMs(row.next_review_at);
}

/** A person has been marked once a human recorded how a contact went. */
export function isMarked(row: Pick<WorklistRow, "last_contact_outcome_at">): boolean {
  return Boolean(row.last_contact_outcome_at);
}

/** 555-0100 to 555-0199 is reserved for fiction: a test record, never a person. */
function isFictionalNumber(phone: string | null | undefined): boolean {
  return /55501\d{2}$/.test((phone ?? "").replace(/\D+/g, ""));
}

/** Open, with a real number that can be dialled and is not marked bad. */
export function canBeCalled(row: WorklistRow): boolean {
  return isOpen(row) && !row.phone_bad_at && isDialablePhone(row.phone) && !isFictionalNumber(row.phone);
}

/**
 * Where a person sits in the queue, or null when they should not be called right now
 * (closed, no working number, or already marked with a next step that is not due yet).
 */
export function tierOf(row: WorklistRow, nowMs: number): CallTier | null {
  if (!canBeCalled(row)) return null;
  if (isMarked(row)) {
    const due = dueMs(row);
    if (due === null || due > nowMs) return null;
    return row.last_contact_outcome === "callback" ? "callback_due" : "followup_due";
  }
  if (row.license_status === "licensed") return "licensed_new";
  if (row.license_status === "pending") return "pending_new";
  const created = parseMs(row.created_at);
  if (created !== null && nowMs - created <= FRESH_DAYS * DAY_MS) return "fresh_unlicensed";
  return "older_unlicensed";
}

const TIER_RANK: Record<CallTier, number> = Object.fromEntries(CALL_TIERS.map((t, i) => [t, i])) as Record<CallTier, number>;

export interface QueueOptions {
  /** Put this person first (opened from an alert or a link). */
  pinnedId?: string | null;
  /** Skipped this session: kept, but moved behind everyone else. */
  skipped?: ReadonlySet<string>;
}

/**
 * The calling order. People who can be called right now come first; inside that:
 * promised callbacks, licensed nobody has called, licence pending, unlicensed from the
 * last 14 days, follow-ups that came due, then older unlicensed. New people are newest
 * first (speed wins); due items are licensed first, then the longest overdue.
 */
export function buildCallQueue(rows: readonly WorklistRow[], now: Date, options: QueueOptions = {}): CallQueueItem[] {
  const nowMs = now.getTime();
  const skipped = options.skipped ?? new Set<string>();
  const items: CallQueueItem[] = [];
  for (const row of rows) {
    const pinned = Boolean(options.pinnedId) && row.id === options.pinnedId && canBeCalled(row);
    const tier = pinned ? "pinned" : tierOf(row, nowMs);
    if (!tier) continue;
    items.push({ row, tier, inWindow: inCallWindow(row, now) });
  }
  const licensedFirst = (r: WorklistRow) => (r.license_status === "licensed" ? 0 : r.license_status === "pending" ? 1 : 2);
  return items.sort((a, b) => {
    if (a.tier === "pinned" || b.tier === "pinned") return a.tier === b.tier ? 0 : a.tier === "pinned" ? -1 : 1;
    const skipA = skipped.has(a.row.id) ? 1 : 0;
    const skipB = skipped.has(b.row.id) ? 1 : 0;
    if (skipA !== skipB) return skipA - skipB;
    if (a.inWindow !== b.inWindow) return a.inWindow ? -1 : 1;
    if (a.tier !== b.tier) return TIER_RANK[a.tier] - TIER_RANK[b.tier];
    if (a.tier === "callback_due" || a.tier === "followup_due") {
      const lic = licensedFirst(a.row) - licensedFirst(b.row);
      if (lic !== 0) return lic;
      return (dueMs(a.row) ?? 0) - (dueMs(b.row) ?? 0);
    }
    return (parseMs(b.row.created_at) ?? 0) - (parseMs(a.row.created_at) ?? 0);
  });
}

export interface CallNowCounts {
  /** Open applicants nobody has marked yet. The number to drive to zero. */
  unmarked: number;
  unmarkedLicensed: number;
  /** Unmarked and cannot be dialled: no number, or the number is marked bad. */
  unmarkedNoPhone: number;
  /** Outcomes recorded today (Phoenix day), by anyone. */
  markedToday: number;
  /** Of those, the calls where a person picked up. */
  reachedToday: number;
  bookedToday: number;
}

const REACHED: ReadonlySet<string> = new Set(["callback", "interested", "appointment_booked", "not_interested", "do_not_contact"]);

export function callNowCounts(rows: readonly WorklistRow[], now: Date): CallNowCounts {
  const { start, end } = phoenixDayBounds(now);
  const out: CallNowCounts = { unmarked: 0, unmarkedLicensed: 0, unmarkedNoPhone: 0, markedToday: 0, reachedToday: 0, bookedToday: 0 };
  for (const row of rows) {
    const markedAt = parseMs(row.last_contact_outcome_at);
    if (markedAt !== null && markedAt >= start && markedAt < end) {
      out.markedToday += 1;
      if (REACHED.has(row.last_contact_outcome ?? "")) out.reachedToday += 1;
      if (row.last_contact_outcome === "appointment_booked") out.bookedToday += 1;
    }
    if (!isOpen(row) || isMarked(row)) continue;
    out.unmarked += 1;
    if (row.license_status === "licensed") out.unmarkedLicensed += 1;
    if (!canBeCalled(row)) out.unmarkedNoPhone += 1;
  }
  return out;
}

export const CALL_TAPS = [
  "interested",
  "booked",
  "no_answer",
  "voicemail",
  "callback",
  "not_interested",
  "wrong_number",
  "do_not_contact",
] as const;
export type CallTap = (typeof CALL_TAPS)[number];

export interface TapDefinition {
  tap: CallTap;
  label: string;
  /** What the tap does, in a few words, under the label. */
  detail: string;
  /** The person named a time: ask for it before saving. */
  needsTime: boolean;
  /** Ends outreach to this person: ask once before saving. */
  confirm: boolean;
  /** They picked up. Drives the bigger cheer and the streak. */
  reached: boolean;
}

export const TAP_DEFINITIONS: readonly TapDefinition[] = [
  { tap: "interested", label: "Interested", detail: "Wants in", needsTime: false, confirm: false, reached: true },
  { tap: "booked", label: "Booked a call", detail: "Pick the time", needsTime: true, confirm: false, reached: true },
  { tap: "no_answer", label: "No answer", detail: "Try again later", needsTime: false, confirm: false, reached: false },
  { tap: "voicemail", label: "Left voicemail", detail: "Try again later", needsTime: false, confirm: false, reached: false },
  { tap: "callback", label: "Call back", detail: "Pick the time", needsTime: true, confirm: false, reached: true },
  { tap: "not_interested", label: "Not interested", detail: "Closes them", needsTime: false, confirm: false, reached: true },
  { tap: "wrong_number", label: "Wrong number", detail: "Marks the phone bad", needsTime: false, confirm: false, reached: false },
  { tap: "do_not_contact", label: "Do not contact", detail: "Stops all outreach", needsTime: false, confirm: true, reached: true },
] as const;

export function tapDefinition(tap: CallTap): TapDefinition {
  return TAP_DEFINITIONS.find((d) => d.tap === tap) ?? TAP_DEFINITIONS[0];
}

export interface TapPlan {
  outcome: ContactOutcome;
  channel: ContactChannel;
  notes: string | null;
  nextAction: string | null;
  nextActionDueAt: string | null;
  waitingReason: string | null;
  nextReviewAt: string | null;
}

function atHour(base: Date, addDays: number, hour: number): Date {
  const d = new Date(base);
  d.setDate(d.getDate() + addDays);
  d.setHours(hour, 0, 0, 0);
  return d;
}

/**
 * When to try someone who did not pick up. First miss: three hours later the same day
 * when that still lands before 6 PM, otherwise tomorrow at 10 AM. A second miss in a row
 * moves two days out to 5 PM, a different time of day from the usual first attempt.
 */
export function nextTryAt(row: Pick<WorklistRow, "last_contact_outcome">, now: Date): Date {
  if (row.last_contact_outcome === "no_answer") return atHour(now, 2, 17);
  const later = new Date(now.getTime() + 3 * HOUR_MS);
  if (later.getDate() === now.getDate() && later.getHours() < 18) return later;
  return atHour(now, 1, 10);
}

/** Time picks for "Call back" and "Booked a call". Only future times are offered. */
export function quickTimes(now: Date): { label: string; at: Date }[] {
  const picks = [
    { label: "In 1 hour", at: new Date(now.getTime() + HOUR_MS) },
    { label: "Today 5 PM", at: atHour(now, 0, 17) },
    { label: "Tomorrow 10 AM", at: atHour(now, 1, 10) },
    { label: "Tomorrow 2 PM", at: atHour(now, 1, 14) },
    { label: "Tomorrow 6 PM", at: atHour(now, 1, 18) },
  ];
  return picks.filter((p) => p.at.getTime() > now.getTime() + 20 * 60 * 1000);
}

/**
 * The full record one tap writes. record_recruiting_outcome() refuses an open item with
 * no dated next step, so every tap that keeps the person open carries one. Returns null
 * when the tap needs a time and none was given.
 */
export function planForTap(tap: CallTap, row: WorklistRow, now: Date, when?: Date | null): TapPlan | null {
  const base = { channel: "call" as const, notes: null, waitingReason: null, nextReviewAt: null };
  switch (tap) {
    case "interested":
      return {
        ...base,
        outcome: "interested",
        nextAction: row.license_status === "licensed" ? "Check they started contracting" : "Check they started licensing",
        nextActionDueAt: atHour(now, 1, 10).toISOString(),
      };
    case "booked":
      if (!when) return null;
      return { ...base, outcome: "appointment_booked", nextAction: "Interview", nextActionDueAt: when.toISOString() };
    case "no_answer":
      return { ...base, outcome: "no_answer", nextAction: "Try again", nextActionDueAt: nextTryAt(row, now).toISOString() };
    case "voicemail":
      return { ...base, outcome: "no_answer", notes: "Left a voicemail", nextAction: "Try again", nextActionDueAt: nextTryAt(row, now).toISOString() };
    case "callback":
      if (!when) return null;
      return { ...base, outcome: "callback", nextAction: "Call back", nextActionDueAt: when.toISOString() };
    case "not_interested":
      return { ...base, outcome: "not_interested", nextAction: null, nextActionDueAt: null };
    case "wrong_number":
      return { ...base, outcome: "wrong_number", nextAction: "Email for a working number", nextActionDueAt: atHour(now, 1, 10).toISOString() };
    case "do_not_contact":
      return { ...base, outcome: "do_not_contact", nextAction: null, nextActionDueAt: null };
  }
}

/** "3 days ago", "5 hours ago", "just now": how long since they applied. */
export function appliedAgo(createdAt: string | null | undefined, now: Date): string {
  const created = parseMs(createdAt);
  if (created === null) return "date unknown";
  const mins = Math.max(0, Math.floor((now.getTime() - created) / 60_000));
  if (mins < 5) return "just now";
  if (mins < 60) return `${mins} minutes ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  const days = Math.floor(hours / 24);
  if (days < 60) return days === 1 ? "1 day ago" : `${days} days ago`;
  const months = Math.floor(days / 30);
  return `${months} months ago`;
}

/** The first thing to say. Short on purpose: the call is the work, not the script. */
export function openerFor(row: Pick<WorklistRow, "first_name" | "license_status">): string {
  const name = row.first_name?.trim() || "there";
  if (row.license_status === "licensed") {
    return `Hey ${name}, it's Sam with Galaxy. You applied with us and you're already licensed. Got two minutes?`;
  }
  return `Hey ${name}, it's Sam with Galaxy. You applied to join the team. Got two minutes?`;
}

export interface StreakState {
  /** Phoenix day the numbers belong to (epoch ms of its start). */
  day: number;
  /** Marks in a row this day without a skip. */
  streak: number;
  best: number;
}

export const STREAK_STORAGE_KEY = "galaxy:call-now:streak:v1";

export function emptyStreak(now: Date): StreakState {
  return { day: phoenixDayBounds(now).start, streak: 0, best: 0 };
}

/** Yesterday's streak does not carry over: a new Phoenix day starts at zero. */
export function readStreak(raw: string | null, now: Date): StreakState {
  const fresh = emptyStreak(now);
  if (!raw) return fresh;
  try {
    const parsed = JSON.parse(raw) as Partial<StreakState>;
    if (parsed.day !== fresh.day) return fresh;
    const streak = Number.isFinite(parsed.streak) ? Math.max(0, Math.floor(parsed.streak as number)) : 0;
    const best = Number.isFinite(parsed.best) ? Math.max(streak, Math.floor(parsed.best as number)) : streak;
    return { day: fresh.day, streak, best };
  } catch (error) {
    // empty-catch-allow: a corrupt stored streak starts over, it never blocks the page
    void error;
    return fresh;
  }
}

export function bumpStreak(state: StreakState, now: Date): StreakState {
  const base = state.day === phoenixDayBounds(now).start ? state : emptyStreak(now);
  const streak = base.streak + 1;
  return { day: base.day, streak, best: Math.max(base.best, streak) };
}

export function breakStreak(state: StreakState, now: Date): StreakState {
  const base = state.day === phoenixDayBounds(now).start ? state : emptyStreak(now);
  return { ...base, streak: 0 };
}

/** Every fifth mark in a row gets the bigger cheer. */
export function isStreakMilestone(streak: number): boolean {
  return streak > 0 && streak % 5 === 0;
}

/** owner_speed_to_lead(): applicants in the last N days and how fast a person reached them. */
export interface SpeedToLead {
  days: number;
  applied: number;
  called: number;
  waiting: number;
  within_15: number;
  median_minutes: number | null;
}

/** Working minutes as words: "9 working min", "2h 5m of working time". */
export function workingMinutes(minutes: number): string {
  const whole = Math.max(0, Math.round(minutes));
  if (whole < 60) return `${whole} working min`;
  const rest = whole % 60;
  return `${Math.floor(whole / 60)}h${rest ? ` ${rest}m` : ""} of working time`;
}

/** One sentence for the speed-to-lead number. Null when there is nothing to say yet. */
export function speedToLeadLine(speed: SpeedToLead | null | undefined): string | null {
  if (!speed || typeof speed.applied !== "number" || typeof speed.called !== "number") return null;
  if (speed.applied === 0) return "No applicants in this window.";
  const median = typeof speed.median_minutes === "number" ? `, median ${workingMinutes(speed.median_minutes)}` : "";
  const waiting = speed.waiting > 0 ? ` ${speed.waiting} still waiting on a first call.` : " Nobody is waiting.";
  return `${speed.called} of ${speed.applied} applicants called${median}.${waiting}`;
}

