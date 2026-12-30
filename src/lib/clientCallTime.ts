import { leadLocalTime } from "@/lib/galaxyDialer";

/**
 * A callback or appointment is picked on the agent's own clock. This says what that is for the client, and stops a time
 * they would be asleep: 12-22 and 12-24, two call-backs were saved for the middle of the client's night (AM for PM).
 * 8 AM to 9 PM is the widest any state allows. Null when no time is picked yet or the state is unknown.
 */
export function clientCallTime(state: string | null | undefined, at: Date): { time: string; ok: boolean } | null {
  if (Number.isNaN(at.getTime())) return null;
  const time = leadLocalTime(state, at);
  const m = time ? /^(\d{1,2}):(\d{2}) ([AP])M$/.exec(time) : null;
  if (!time || !m) return null;
  const hour = (Number(m[1]) % 12) + (m[3] === "P" ? 12 : 0);
  return { time, ok: hour >= 8 && (hour < 21 || (hour === 21 && m[2] === "00")) };
}

/** The line under the time picker. */
export function clientCallTimeText(t: { time: string; ok: boolean }): string {
  return t.ok ? `${t.time} for them` : `That is ${t.time} for them. Check AM or PM.`;
}
