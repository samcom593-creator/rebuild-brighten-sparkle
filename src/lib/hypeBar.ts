// MP-HYPE (Sam, 2026-12-07): one slim strip across the top of the signed-in
// site. Names fly across when someone closes or hires, the colour follows the
// selling day in Eastern time, and the team bar moves toward the daily goal.
// The server returns the bar's numbers already in their shown form.

export type HypePhase = "off" | "morning" | "lunch" | "push" | "urgent" | "weekend";
export type HypeEvent = { k: "deal" | "hire" | "lead"; name: string; n: number; at: string | null };
export type HypeBarData = {
  progress: number;
  goal: number;
  deals: number;
  events: HypeEvent[];
  mine: { ap: number; referrals: number; hires: number; study?: number } | null;
};

/** How long each name stays on screen (Sam: 3–4 seconds). */
export const HYPE_MESSAGE_MS = 4_000;
/** Recent names replay this often so the strip stays alive without nagging. */
export const HYPE_REPLAY_MS = 4 * 60_000;
export const HYPE_POLL_MS = 60_000;

/** Fractional hour of the day in New York (handles DST through Intl). */
export function easternHour(now: Date = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", hour: "numeric", minute: "numeric", hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find(p => p.type === "hour")?.value ?? 0);
  const minute = Number(parts.find(p => p.type === "minute")?.value ?? 0);
  return (hour % 24) + minute / 60;
}

/** Day of week in New York, 0 = Sunday. */
function easternDow(now: Date): number {
  const wd = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", weekday: "short" }).format(now);
  return Math.max(0, ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(wd));
}

/**
 * 8 AM–1 PM momentum, 1–3 PM lunch closing window, 3–7 PM push, 7–11 PM last call.
 * Saturday and Sunday read as the weekend (2026-12-19: "Monday sets the week" was showing on Saturdays).
 */
export function hypePhase(now: Date = new Date()): HypePhase {
  const h = easternHour(now);
  if (h < 8 || h >= 23) return "off";
  const dow = easternDow(now);
  if (dow === 0 || dow === 6) return "weekend";
  if (h < 13) return "morning";
  if (h < 15) return "lunch";
  if (h < 19) return "push";
  return "urgent";
}

export const PHASE_COPY: Record<Exclude<HypePhase, "off">, string> = {
  morning: "Momentum hours. Monday sets the week, today sets tomorrow",
  lunch: "Closing window. People are on lunch, start closing",
  push: "Afternoon push. Stack the next deal",
  urgent: "Last call. Who gets the last deal of the day?",
  weekend: "Weekend power hour, at your own pace: one lesson and a dial block",
};

/**
 * The "Today:" goals chip, positive-only (directive 2): a goal of 0 is left out, never shown as $0,
 * and nothing renders when every goal is 0.
 */
export function myGoalsLine(mine: HypeBarData["mine"]): string | null {
  if (!mine) return null;
  const parts: string[] = [];
  if (mine.ap > 0) parts.push(compactMoney(mine.ap));
  if (mine.referrals > 0) parts.push(`${mine.referrals} ref`);
  if (mine.hires > 0) parts.push(`${mine.hires} hire${mine.hires === 1 ? "" : "s"}`);
  if ((mine.study ?? 0) > 0) parts.push(`${mine.study} min study`);
  return parts.length ? `Today: ${parts.join(" · ")}` : null;
}

export function eventLine(e: HypeEvent): string {
  const n = Math.max(1, Math.round(e.n || 1));
  if (e.k === "lead") return `Power-up: ${e.name} took #1 today with ${n} deals`;
  if (e.k === "hire") return n === 1 ? `${e.name} just hired an agent` : `${e.name} just hired ${n} agents`;
  return n === 1 ? `${e.name} just closed a deal` : `${e.name} has closed ${n} deals today`;
}

export function eventKey(e: HypeEvent): string {
  return `${e.k}:${e.name}:${e.n}`;
}

export function compactMoney(value: number): string {
  const v = Math.max(0, value);
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(v >= 10_000_000 ? 0 : 1)}M`;
  if (v >= 1_000) return `$${(v / 1_000).toFixed(v >= 100_000 ? 0 : 1).replace(/\.0$/, "")}K`;
  return `$${Math.round(v)}`;
}

export function progressPct(data: Pick<HypeBarData, "progress" | "goal"> | null | undefined): number {
  if (!data || !(data.goal > 0)) return 0;
  return Math.max(0, Math.min(100, (data.progress / data.goal) * 100));
}

/** Strict reader for the RPC payload: anything malformed hides the bar. */
export function readHypeBar(raw: unknown): HypeBarData | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const progress = Number(r.progress), goal = Number(r.goal), deals = Number(r.deals ?? 0);
  if (!Number.isFinite(progress) || !Number.isFinite(goal) || goal <= 0) return null;
  const events = Array.isArray(r.events) ? r.events.flatMap((e): HypeEvent[] => {
    if (!e || typeof e !== "object") return [];
    const x = e as Record<string, unknown>;
    const name = typeof x.name === "string" ? x.name.trim() : "";
    if ((x.k !== "deal" && x.k !== "hire" && x.k !== "lead") || !name) return [];
    return [{ k: x.k, name, n: Number(x.n) || 1, at: typeof x.at === "string" ? x.at : null }];
  }) : [];
  const m = r.mine as Record<string, unknown> | null | undefined;
  const mine = m && typeof m === "object" && Number.isFinite(Number(m.ap))
    ? { ap: Number(m.ap), referrals: Number(m.referrals) || 0, hires: Number(m.hires) || 0, study: Number(m.study) || 0 } : null;
  return { progress, goal, deals: Number.isFinite(deals) ? deals : 0, events, mine };
}

const STATE_NAMES: Record<string, string> = {
  ALABAMA: "AL", ALASKA: "AK", ARIZONA: "AZ", ARKANSAS: "AR", CALIFORNIA: "CA", COLORADO: "CO", CONNECTICUT: "CT",
  DELAWARE: "DE", "DISTRICT OF COLUMBIA": "DC", FLORIDA: "FL", GEORGIA: "GA", HAWAII: "HI", IDAHO: "ID", ILLINOIS: "IL",
  INDIANA: "IN", IOWA: "IA", KANSAS: "KS", KENTUCKY: "KY", LOUISIANA: "LA", MAINE: "ME", MARYLAND: "MD",
  MASSACHUSETTS: "MA", MICHIGAN: "MI", MINNESOTA: "MN", MISSISSIPPI: "MS", MISSOURI: "MO", MONTANA: "MT",
  NEBRASKA: "NE", NEVADA: "NV", "NEW HAMPSHIRE": "NH", "NEW JERSEY": "NJ", "NEW MEXICO": "NM", "NEW YORK": "NY",
  "NORTH CAROLINA": "NC", "NORTH DAKOTA": "ND", OHIO: "OH", OKLAHOMA: "OK", OREGON: "OR", PENNSYLVANIA: "PA",
  "RHODE ISLAND": "RI", "SOUTH CAROLINA": "SC", "SOUTH DAKOTA": "SD", TENNESSEE: "TN", TEXAS: "TX", UTAH: "UT",
  VERMONT: "VT", VIRGINIA: "VA", WASHINGTON: "WA", "WEST VIRGINIA": "WV", WISCONSIN: "WI", WYOMING: "WY",
};
export const STATE_CODES: ReadonlySet<string> = new Set(Object.values(STATE_NAMES));

/** "az, Texas / FL" → ["AZ","FL","TX"]. Typed into a states-only field, so any code counts. */
export function parseStates(input: string): string[] {
  const found = new Set<string>();
  let rest = ` ${input.toUpperCase().replace(/[^A-Z]+/g, " ")} `;
  for (const name of Object.keys(STATE_NAMES).sort((a, b) => b.length - a.length)) {
    if (rest.includes(` ${name} `)) { found.add(STATE_NAMES[name]); rest = rest.split(` ${name} `).join(" "); }
  }
  for (const token of rest.split(" ")) if (STATE_CODES.has(token)) found.add(token);
  return [...found].sort();
}
