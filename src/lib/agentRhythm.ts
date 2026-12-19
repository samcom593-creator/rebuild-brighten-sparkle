/**
 * Agent morning rhythm (Sam 2026-12-18, directives 5 and 8): every agent shows up every morning,
 * checks in, joins the weekday team huddle, and a new hire's first week carries them into Monday.
 *
 * Pure helpers only, so the Home "Today" card, the check-in dialog and their tests share one source.
 * The huddle facts follow Sam's Google Calendar series "Team huddle (10:00 AM Central)":
 * weekdays, 10:00 AM Central, in Slack, camera on.
 */

/** The one sentence every agent-facing surface uses for the huddle. */
export const HUDDLE_LINE = "Team huddle, 10:00 AM Central, weekdays, in Slack #general. Camera on.";
/** The Slack channel the huddle runs in (same link as COMPANY_HUB in SlackJoinCard). */
export const HUDDLE_CHANNEL_URL = "https://apex-financial-co.slack.com/archives/C0BSRRNVC2V";
export const HUDDLE_HOUR_CENTRAL = 10;

/** Window event the Home card fires to open the morning check-in dialog. */
export const OPEN_CHECKIN_EVENT = "galaxy:open-checkin";

export type CheckinStatus = {
  eligible: boolean;
  done: boolean;
  day: string | null;
  firstName: string;
  needsStates: boolean;
  licensed: boolean;
  streak: number;
  hireDay: string | null;
  prompt: boolean;
  huddleUrl: string;
  slackInviteUrl: string;
  weekendTitle: string;
  weekendUrl: string;
};

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const ymd = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : null);
const safeUrl = (v: unknown) => (/^https:\/\//i.test(text(v)) ? text(v) : "");

/** Reads galaxy_checkin_today(); anything malformed reads as "not asked". */
export function readCheckinStatus(raw: unknown): CheckinStatus {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const streak = Number(r.streak);
  return {
    eligible: r.eligible === true,
    done: r.done === true,
    day: ymd(r.day),
    firstName: text(r.first_name),
    needsStates: r.needs_states === true,
    licensed: r.licensed === true,
    streak: Number.isFinite(streak) && streak > 0 ? Math.floor(streak) : 0,
    hireDay: ymd(r.hire_day),
    prompt: r.prompt !== false,
    huddleUrl: safeUrl(r.huddle_url),
    slackInviteUrl: safeUrl(r.slack_invite_url),
    weekendTitle: text(r.weekend_title),
    weekendUrl: safeUrl(r.weekend_url),
  };
}

/** Positive-only: a streak shows once it is 2 or more, never a 0 or a 1. */
export function streakLabel(streak: number): string | null {
  return Number.isFinite(streak) && streak >= 2 ? `${Math.floor(streak)} days in a row` : null;
}

type CentralNow = { dow: number; hour: number; minute: number };

/** Day of week (0 = Sunday) and time of day in Central time, DST-aware. */
export function centralNow(now: Date = new Date()): CentralNow {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago", weekday: "short", hour: "numeric", minute: "numeric", hourCycle: "h23",
  }).formatToParts(now);
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const dow = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { dow: dow < 0 ? 0 : dow, hour: Number(get("hour")) % 24, minute: Number(get("minute")) || 0 };
}

export type HuddleTiming = { label: string; countdown: string | null; startedToday: boolean };

/** When the next weekday huddle is, in words. The 10 o'clock hour reads "Started at 10:00 AM Central". */
export function nextHuddle(now: Date = new Date()): HuddleTiming {
  const c = centralNow(now);
  const weekday = c.dow >= 1 && c.dow <= 5;
  const mins = c.hour * 60 + c.minute;
  const start = HUDDLE_HOUR_CENTRAL * 60;
  if (weekday && mins < start) {
    const left = Math.max(0, start - mins);
    const h = Math.floor(left / 60), m = left % 60;
    return { label: "Today at 10:00 AM Central", countdown: h ? `in ${h}h ${m}m` : `in ${m}m`, startedToday: false };
  }
  if (weekday && mins < start + 60) return { label: "Started at 10:00 AM Central. Jump in", countdown: null, startedToday: true };
  // Friday after the huddle, Saturday and Sunday: the next one is Monday.
  if (c.dow === 5 || c.dow === 6 || (c.dow === 0)) {
    return { label: c.dow === 0 ? "Tomorrow, Monday at 10:00 AM Central" : "Monday at 10:00 AM Central", countdown: null, startedToday: false };
  }
  return { label: "Tomorrow at 10:00 AM Central", countdown: null, startedToday: false };
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const dayIndex = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
const addDays = (d: string, n: number) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};
const daysBetween = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / 86_400_000);

export type PlanStep = { day: string; when: string; text: string; href: string; isToday: boolean };
export type FirstWeekPlan = { dayNumber: number; title: string; subtitle: string; steps: PlanStep[] };

/**
 * A new hire's first week, adapted to the day they were hired. A Wednesday to Sunday hire gets
 * "Ready by Monday": one thing per day until the Monday huddle. A Monday or Tuesday hire gets the rest
 * of the week. Shown for the first 7 days only (day 1 = hire day). Never a count of leads or a deadline missed.
 */
export function firstWeekPlan(
  hireDay: string | null,
  today: string | null,
  licensed: boolean,
  weekend?: { title: string; url: string },
): FirstWeekPlan | null {
  if (!hireDay || !today) return null;
  const age = daysBetween(hireDay, today);
  if (age < 0 || age > 6) return null;
  const hireDow = dayIndex(hireDay);
  const midweek = hireDow === 0 || hireDow >= 3;
  const nextMonday = (from: string) => addDays(from, ((8 - dayIndex(from)) % 7) || 7);
  let end = midweek ? nextMonday(hireDay) : addDays(hireDay, 5 - hireDow);
  if (daysBetween(today, end) < 0) end = nextMonday(today);

  const steps: PlanStep[] = [];
  for (let d = today; daysBetween(d, end) >= 0 && steps.length < 7; d = addDays(d, 1)) {
    const dow = dayIndex(d);
    const offset = daysBetween(today, d);
    const when = offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : DAY_NAMES[dow];
    const step = (body: string, href: string) => steps.push({ day: d, when, text: body, href, isToday: offset === 0 });
    if (d === hireDay) {
      step("Join Slack, say hello in #general and watch the welcome video.", "/welcome");
    } else if (dow === 1 && midweek) {
      step("Monday 10:00 AM Central huddle in Slack, camera on. Your first full week starts here.", "/dashboard");
    } else if (dow === 6) {
      if (weekend?.title) step(weekend.title, weekend.url || "/dashboard/training");
      else step(licensed
        ? "Saturday power hour, self-paced: one training lesson, then a dial block."
        : "Saturday power hour, self-paced: one study block on your licensing path.", licensed ? "/dashboard/training" : "/get-licensed");
    } else if (dow === 0) {
      step("Plan your week: pick your Monday targets so you check in fast before the huddle.", "/dashboard");
    } else {
      step(licensed
        ? "10:00 AM Central huddle, then one training lesson and a dial block."
        : "10:00 AM Central huddle, then one study block on your licensing path.", licensed ? "/dashboard/training" : "/get-licensed");
    }
  }
  return {
    dayNumber: age + 1,
    title: midweek ? "Ready by Monday" : "Your first week",
    subtitle: `Day ${age + 1} with the team`,
    steps,
  };
}

/** Saturday self-paced power hour line for anyone past their first week (Friday evening through Sunday). */
export function weekendLine(now: Date, licensed: boolean, weekend?: { title: string; url: string }): { text: string; href: string } | null {
  const { dow, hour } = centralNow(now);
  const show = dow === 6 || dow === 0 || (dow === 5 && hour >= 12);
  if (!show) return null;
  if (weekend?.title) return { text: weekend.title, href: weekend.url || "/dashboard/training" };
  if (dow === 0) return { text: "Sunday: plan your week and be on the Monday 10:00 AM Central huddle.", href: "/dashboard" };
  return licensed
    ? { text: "Saturday power hour, self-paced: one training lesson, then a dial block.", href: "/dashboard/training" }
    : { text: "Saturday power hour, self-paced: one study block on your licensing path.", href: "/get-licensed" };
}
