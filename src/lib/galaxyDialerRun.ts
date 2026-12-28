/**
 * The agent's run on the dialer today (Sam 12-19: make dialing aggressive and gamified, never discouraging).
 *
 * Only the agent's own work, counted from the outcomes they save on the call screen: calls worked, real conversations,
 * call-backs booked, sales, and calls in a row without a break. Every number only goes up during the day. Nothing here
 * says how old a lead is, what grade it is, how many leads are left, or how anyone else is doing.
 *
 * Kept per dialer login and per Phoenix day in this browser, so a reload never zeroes it. One entry per call, keyed by
 * the call, so tapping an outcome again on the same call (a save that did not go through) changes it, never adds one.
 */

/** A call counts as a conversation at a minute of talk, the same line galaxy_my_dialer_stats draws. */
export const TALK_SECONDS = 60;
const CALL_LADDER = [10, 25, 50, 75, 100, 150, 200, 250, 300, 400, 500];
const STREAK_MARKS = [10, 20, 30, 50];

export type RunCall = { o: string; t: number };
export type DialerRun = { day: string; calls: Record<string, RunCall>; streak: number; best: number };
export type RunTotals = { calls: number; talks: number; callbacks: number; sold: number; streak: number; best: number };

export function phoenixDay(now: number = Date.now()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(now));
}

export function emptyRun(day: string): DialerRun {
  return { day, calls: {}, streak: 0, best: 0 };
}

export function runTotals(run: DialerRun): RunTotals {
  const calls = Object.values(run.calls);
  return {
    calls: calls.length,
    talks: calls.filter((c) => c.t >= TALK_SECONDS || c.o === "SALE").length,
    callbacks: calls.filter((c) => c.o === "CALLBK").length,
    sold: calls.filter((c) => c.o === "SALE").length,
    streak: run.streak,
    best: run.best,
  };
}

/** The next call count to beat, and how many calls are left to it. */
export function nextCallGoal(calls: number): { goal: number; left: number; from: number } {
  const step = CALL_LADDER.find((g) => g > calls) ?? Math.ceil((calls + 1) / 100) * 100;
  const from = [...CALL_LADDER].reverse().find((g) => g <= calls) ?? 0;
  return { goal: step, left: step - calls, from: Math.min(from, step) };
}

/** What to flash when an outcome is saved, or null. The biggest moment wins. */
export function runFlash(before: RunTotals, after: RunTotals): string | null {
  if (after.sold > before.sold) return after.sold === 1 ? "Sold. First one today. Post it while it's fresh." : `Sold. That's ${after.sold} today.`;
  if (after.callbacks > before.callbacks) return "Call-back booked. Money on the calendar.";
  if (after.talks > before.talks) {
    if (after.talks === 1) return "First real conversation today. Now close one.";
    if (after.talks % 5 === 0) return `${after.talks} real conversations today. Keep pushing.`;
  }
  if (after.calls > before.calls && CALL_LADDER.includes(after.calls)) return `${after.calls} calls worked. Keep the line hot.`;
  if (after.streak > before.streak && STREAK_MARKS.includes(after.streak)) return `${after.streak} calls in a row. Don't stop now.`;
  return null;
}

/** Save an outcome for one call. A call already counted keeps its place and takes the newer outcome. */
export function recordCall(run: DialerRun, call: string, outcome: string, talkSeconds: number | null, now: number = Date.now()): DialerRun {
  const base = run.day === phoenixDay(now) ? run : emptyRun(phoenixDay(now));
  const seen = Object.prototype.hasOwnProperty.call(base.calls, call);
  const t = Math.max(0, Math.round(talkSeconds ?? 0));
  const streak = seen ? base.streak : base.streak + 1;
  return {
    day: base.day,
    calls: { ...base.calls, [call]: { o: outcome, t: seen ? Math.max(t, base.calls[call].t) : t } },
    streak,
    best: Math.max(base.best, streak),
  };
}

/** A pause ends the streak (the best one stays). */
export function breakStreak(run: DialerRun): DialerRun {
  return run.streak === 0 ? run : { ...run, streak: 0 };
}

const storeKey = (login: string) => `galaxy-dialer-run:${login}`;

export function loadRun(login: string, now: number = Date.now()): DialerRun {
  const day = phoenixDay(now);
  try {
    const raw = JSON.parse(window.localStorage.getItem(storeKey(login)) ?? "null") as DialerRun | null;
    if (raw && raw.day === day && raw.calls && typeof raw.calls === "object") {
      return { day, calls: raw.calls, streak: Number(raw.streak) || 0, best: Number(raw.best) || 0 };
    }
  } catch { // empty-catch-allow:localstorage-incognito (private mode or a damaged entry: start today's run fresh)
  }
  return emptyRun(day);
}

export function saveRun(login: string, run: DialerRun): void {
  try { window.localStorage.setItem(storeKey(login), JSON.stringify(run)); } catch { // empty-catch-allow:localstorage-incognito
  }
}
