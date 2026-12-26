/**
 * The team huddle: one fact, read from one place (MP-316 part 3, 2026-12-25).
 *
 * Before this, the screens disagreed: Home (JoinYourTeam) said Monday at 10:00 AM Central in Slack
 * #general, the welcome page said Monday on Discord, and the training handoff said Monday. Two owner
 * sources disagree on the days: Sam's written rule of 2026-12-08
 * (supabase/functions/send-licensing-instructions/index.ts) says Monday, and his calendar says Monday to
 * Saturday. Until he settles it, the app states only what both say: Monday, 10:00 AM Central, in Slack,
 * camera on. Every agent-facing mention of the huddle renders from system_settings.team_huddle (seeded
 * by migration 20261225083700) and falls back to TEAM_HUDDLE_DEFAULT. Changing the days is one row
 * update, no deploy. src/tests/lib/teamHuddle.test.ts fails the build when an agent-facing file states
 * a meeting day, time or place in its own words.
 *
 * Pure: no React, no Supabase. src/hooks/useTeamHuddle.ts reads the setting.
 */
import { dateKeyInZone, formatClock, isValidTimeZone, viewerTimeZone, zoneAbbreviation, zonedWallTimeToUtc, zoneOffsetMinutes } from "@/lib/calendarTime";

export const TEAM_HUDDLE_SETTING_KEY = "team_huddle";

export interface TeamHuddle {
  /** ISO weekdays it runs on: 1 = Monday ... 7 = Sunday, ascending, no repeats. */
  days: number[];
  /** Start time, 24-hour "HH:MM", in timeZone. */
  time: string;
  /** The IANA zone the time is set in. */
  timeZone: string;
  /** How long it runs, in minutes. */
  minutes: number;
  /** Where it happens, in plain words, e.g. "Slack". */
  place: string;
  /** A link that opens the place, or null when there is none. */
  joinUrl: string | null;
  /** One short line on what to bring, e.g. "Camera on." Empty when there is nothing to say. */
  bring: string;
}

/**
 * What both owner sources agree on (2026-12-25): Monday, 10:00 AM Central, in Slack, camera on.
 * The 2026-12-08 rule says Monday in #general; the calendar says Monday to Saturday in Slack. So no other
 * day and no channel name until Sam answers.
 */
export const TEAM_HUDDLE_DEFAULT: TeamHuddle = {
  days: [1],
  time: "10:00",
  timeZone: "America/Chicago",
  minutes: 30,
  place: "Slack",
  joinUrl: null,
  bring: "Camera on.",
};

const DAY_NAMES = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

function isHttpsUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password;
  } catch {
    return false;
  }
}

/**
 * The stored setting (system_settings.value is text holding JSON), checked field by field.
 * Anything malformed answers null, and the caller shows the default rather than a broken line.
 */
export function parseTeamHuddle(raw: unknown): TeamHuddle | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try { value = JSON.parse(raw); } catch { return null; }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const o = value as Record<string, unknown>;

  const days = Array.isArray(o.days) ? o.days : null;
  if (!days || days.length === 0 || days.length > 7 || new Set(days).size !== days.length
    || !days.every((d) => Number.isInteger(d) && (d as number) >= 1 && (d as number) <= 7)) return null;

  const time = typeof o.time === "string" && /^([01]?\d|2[0-3]):[0-5]\d$/.test(o.time) ? o.time.padStart(5, "0") : null;
  const timeZone = typeof o.time_zone === "string" && isValidTimeZone(o.time_zone) ? o.time_zone : null;
  const place = typeof o.place === "string" && o.place.trim() && o.place.trim().length <= 60 ? o.place.trim() : null;
  if (!time || !timeZone || !place) return null;

  const minutes = o.minutes === undefined || o.minutes === null ? 30
    : Number.isInteger(o.minutes) && (o.minutes as number) >= 5 && (o.minutes as number) <= 240 ? (o.minutes as number) : null;
  if (minutes === null) return null;

  const joinUrl = o.join_url === undefined || o.join_url === null || o.join_url === "" ? null
    : typeof o.join_url === "string" && isHttpsUrl(o.join_url) ? o.join_url : undefined;
  if (joinUrl === undefined) return null;

  const bring = o.bring === undefined || o.bring === null ? ""
    : typeof o.bring === "string" && o.bring.trim().length <= 140 ? o.bring.trim() : null;
  if (bring === null) return null;

  return { days: [...(days as number[])].sort((a, b) => a - b), time, timeZone, minutes, place, joinUrl, bring };
}

/** "every Monday", "Monday to Saturday", "every day", "every Monday, Wednesday and Friday". */
export function huddleDaysLabel(days: readonly number[]): string {
  const sorted = [...new Set(days)].filter((d) => Number.isInteger(d) && d >= 1 && d <= 7).sort((a, b) => a - b);
  if (sorted.length === 0) return "";
  if (sorted.length === 7) return "every day";
  const consecutive = sorted.every((d, i) => i === 0 || d === sorted[i - 1] + 1);
  if (sorted.length >= 3 && consecutive) return `${DAY_NAMES[sorted[0] - 1]} to ${DAY_NAMES[sorted[sorted.length - 1] - 1]}`;
  const names = sorted.map((d) => DAY_NAMES[d - 1]);
  return `every ${names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`}`;
}

/**
 * The name people use for a zone: "Central", "Eastern", "Pacific", "Mountain", "Arizona" (Phoenix keeps
 * standard time all year, so "Mountain" would be wrong half the year). Zones without a one-word name
 * keep their long name ("Philippine Standard Time") or abbreviation ("GMT+8").
 */
export function zoneName(timeZone: string, at: Date): string {
  if (timeZone === "America/Phoenix") return "Arizona";
  try {
    const generic = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" })
      .formatToParts(at).find((p) => p.type === "timeZoneName")?.value;
    if (generic) {
      const oneWord = /^([A-Za-z]+) Time$/.exec(generic);
      return oneWord ? oneWord[1] : generic;
    }
  } catch { // empty-catch-allow:longGeneric-unsupported: an engine without longGeneric falls through to the abbreviation below.
  }
  return zoneAbbreviation(at, timeZone);
}

/** "Arizona time" for a one-word name; a long name already says "Time". */
function zonePhrase(name: string): string {
  return /^[A-Za-z]+$/.test(name) ? `${name} time` : name;
}

function addDaysToKey(dateKey: string, days: number): string {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

function isoWeekdayOfKey(dateKey: string): number {
  const [y, m, d] = dateKey.split("-").map(Number);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 ? 7 : day;
}

/**
 * The start of the huddle that is on now, or of the next one. Computed in the huddle's own zone,
 * so a daylight-saving change moves the viewer's time and never the huddle's.
 */
export function nextHuddleStart(huddle: TeamHuddle, now: Date = new Date()): Date {
  const today = dateKeyInZone(now, huddle.timeZone);
  for (let offset = 0; offset <= 8; offset += 1) {
    const key = addDaysToKey(today, offset);
    if (!huddle.days.includes(isoWeekdayOfKey(key))) continue;
    const start = new Date(zonedWallTimeToUtc(key, huddle.time, huddle.timeZone));
    if (start.getTime() + huddle.minutes * 60_000 > now.getTime()) return start;
  }
  // Only reachable with no days at all, which parseTeamHuddle refuses.
  return new Date(zonedWallTimeToUtc(today, huddle.time, huddle.timeZone));
}

export interface HuddleTimes {
  /** The start this line describes: the huddle on now, or the next one. */
  start: Date;
  /** "10:00 AM" in the huddle's zone. */
  homeClock: string;
  /** "Central". */
  homeZone: string;
  /** "9:00 AM" in the viewer's zone. */
  viewerClock: string;
  /** "Arizona". */
  viewerZone: string;
  /** True when the viewer's clock reads the same as the huddle's zone. */
  sameClock: boolean;
  /** The viewer's weekday for that start, set only when it falls on a different date there ("Tuesday"). */
  viewerDay: string | null;
}

export function huddleTimes(huddle: TeamHuddle, now: Date = new Date(), viewerTz: string = viewerTimeZone()): HuddleTimes {
  const start = nextHuddleStart(huddle, now);
  const viewer = isValidTimeZone(viewerTz) ? viewerTz : huddle.timeZone;
  const sameClock = zoneOffsetMinutes(start, viewer) === zoneOffsetMinutes(start, huddle.timeZone);
  const differentDate = dateKeyInZone(start, viewer) !== dateKeyInZone(start, huddle.timeZone);
  return {
    start,
    homeClock: formatClock(start, huddle.timeZone),
    homeZone: zoneName(huddle.timeZone, start),
    viewerClock: formatClock(start, viewer),
    viewerZone: zoneName(viewer, start),
    sameClock,
    viewerDay: differentDate ? new Intl.DateTimeFormat("en-US", { timeZone: viewer, weekday: "long" }).format(start) : null,
  };
}

function sentence(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * The one line every agent-facing screen shows, in plain words:
 * "Team huddle every Monday at 10:00 AM Central. That is 9:00 AM Arizona time for you. In Slack. Camera on."
 */
export function teamHuddleSentence(huddle: TeamHuddle, options: { now?: Date; viewerTz?: string } = {}): string {
  const t = huddleTimes(huddle, options.now ?? new Date(), options.viewerTz ?? viewerTimeZone());
  const days = huddleDaysLabel(huddle.days);
  const when = `Team huddle ${days} at ${t.homeClock} ${t.homeZone}`;
  const yours = t.sameClock
    ? "That is your time too."
    : `That is ${t.viewerClock}${t.viewerDay ? ` ${t.viewerDay}` : ""} ${zonePhrase(t.viewerZone)} for you.`;
  return [sentence(when), yours, sentence(`In ${huddle.place}`), sentence(huddle.bring)].filter(Boolean).join(" ");
}
