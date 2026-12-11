/**
 * Dial pulse (Sam 2026-12-11): agents should SEE that the dialer went through a voicemail and kept calling, instead of
 * thinking it is slow. galaxy_my_dial_pulse returns what the dialer did on the agent's line in the last 10 minutes.
 */
export type PulseKind = "vm" | "na" | "bad" | "drop" | "you" | "team";
export type DialPulse = {
  ok: boolean; reason?: string; campaign?: string; window_min?: number; dialed?: number;
  vm?: number; na?: number; bad?: number; drop?: number; you?: number; team?: number;
  last_at?: number | null; recent?: { at: number; k: PulseKind }[];
};

/** Plain words an agent reads at a glance. */
export const PULSE_LABEL: Record<PulseKind, string> = {
  vm: "Voicemail · skipped for you",
  na: "No answer · next number",
  bad: "Dead number · next number",
  drop: "Answered · no one was free",
  you: "Live person · sent to you",
  team: "Live person · went to a teammate",
};

/** The one line above the chips: what happened in the window, biggest truths first. */
export function pulseSummary(d: DialPulse | null | undefined): string {
  if (!d?.ok || !d.dialed) return "The dialer is calling for you. Results show here within a minute.";
  const parts = [`${d.dialed} called`];
  if (d.vm) parts.push(`${d.vm} voicemail${d.vm === 1 ? "" : "s"} skipped for you`);
  if (d.na) parts.push(`${d.na} no answer`);
  if (d.bad) parts.push(`${d.bad} dead number${d.bad === 1 ? "" : "s"}`);
  parts.push(`${d.you ?? 0} live to you`);
  return `Last ${d.window_min ?? 10} min: ${parts.join(" · ")}`;
}

/** Seconds since the dialer last placed a call on this line, or null when unknown. */
export function quietFor(d: DialPulse | null | undefined, nowMs: number): number | null {
  return d?.ok && d.last_at ? Math.max(0, Math.round(nowMs / 1000 - d.last_at)) : null;
}
