/**
 * Dial pulse (Sam 2026-12-11): agents should SEE that the dialer went through a voicemail and kept calling, instead of
 * thinking it is slow. galaxy_my_dial_pulse returns what the dialer did on the agent's line in the last 10 minutes.
 */
export type PulseKind = "vm" | "na" | "bad" | "drop" | "you" | "team";
export type DialPulse = {
  ok: boolean; taken_at?: string; reason?: string; campaign?: string; window_min?: number; dialed?: number;
  vm?: number; na?: number; bad?: number; drop?: number; you?: number; team?: number;
  last_at?: number | null; recent?: { at: number; k: PulseKind }[];
  status?: string | null; lines?: DialLine[];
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

/** Voicemail activity on the selected line, including shared lines. */
export function voicemailSummary(pulse: DialPulse | null | undefined): string {
  if (!pulse?.ok || !pulse.campaign) return "Dialer activity";
  const count = pulse.vm ?? 0;
  return `${count} voicemail${count === 1 ? "" : "s"} skipped · last ${pulse.window_min ?? 10} min`;
}

/** Seconds since the dialer last placed a call on this line, or null when unknown. */
export function quietFor(d: DialPulse | null | undefined, nowMs: number): number | null {
  return d?.ok && d.last_at ? Math.max(0, Math.round(nowMs / 1000 - d.last_at)) : null;
}

/** One of the agent's own lines (a state + lead type campaign) with today's results, from galaxy_my_dial_pulse. */
export type DialLine = { id: string; on: boolean; ready: number; dials: number; live: number; drops: number; dialed10: number; live10: number };

const typeOf = (id: string) => (/^GX[A-Z]{2}([A-Z]{3})$/.exec(id)?.[1] ?? null);
const stateOf = (id: string) => (/^GX([A-Z]{2})[A-Z]{3}$/.exec(id)?.[1] ?? null);

/** Real conversations per dial today, with a small prior so a line nobody has dialed yet is not judged on nothing. */
export function lineScore(l: DialLine): number {
  if (!l.on || l.ready <= 0) return -1;
  // The daily totals include the last ten minutes. Weight recent outcomes
  // more heavily, but keep a prior so one answer cannot dominate all day.
  const daily = (l.live + 1) / (l.dials + 20);
  const recent = Math.min(30, l.dialed10);
  if (!recent) return daily;
  return (daily * 20 + recent * l.live10 / l.dialed10) / (20 + recent);
}

/**
 * Sam 12-11: agents do not pick states; the dialer always works all of their states and they pick the lead type.
 * The best of their state lines for that type: the most real conversations per dial today, then the most ready leads.
 * `avoid` lines (the current one, ones already tried) are never picked.
 */
export function pickLine(type: string, lines: readonly DialLine[], avoid: readonly string[] = []): string | null {
  const all = lines.filter((l) => typeOf(l.id) === type && l.on && l.ready > 0);
  const ranked = all.filter((l) => !avoid.includes(l.id)).sort((a, b) => Number(a.drops > 0) - Number(b.drops > 0) || lineScore(b) - lineScore(a) || b.ready - a.ready);
  return ranked[0]?.id ?? null;
}

/** The lead types an agent can pick (their lines, test and pool lines left out), in the house order. */
export function lineTypes(ids: readonly string[], order: readonly string[]): string[] {
  const have = new Set(ids.map(typeOf).filter((t): t is string => !!t));
  return order.filter((t) => have.has(t));
}

/** The states an agent's lines cover, for "Calling all your states". */
export function lineStates(ids: readonly string[]): string[] {
  return Array.from(new Set(ids.map(stateOf).filter((s): s is string => !!s))).sort();
}

/** Target for one uninterrupted Ready stretch, measured separately for each agent. */
export const QUIET_MOVE_MS = 30_000;

export function moveTarget(args: { campaign: string; readySince: number; now: number; lines: readonly DialLine[]; tried: readonly string[]; afterEmpty?: readonly string[] }): string | null {
  const { campaign, readySince, now, lines, tried } = args;
  const current = lines.find(l => l.id === campaign);
  const type = typeOf(campaign);
  if (!current || !type || now - readySince < QUIET_MOVE_MS) return null;
  // An owner-selected sequence only advances once its current queue is spent.
  // Never switch a stocked line for a different lead type based on a quiet stretch.
  if (args.afterEmpty) {
    const i = args.afterEmpty.indexOf(campaign);
    if (i < 0 || !current.on || current.ready !== 0 || !isStatePool(campaign)) return null;
    return args.afterEmpty.slice(i + 1).find(id => isStatePool(id) && stateOf(id) === stateOf(campaign) &&
      !tried.includes(id) && lines.some(l => l.id === id && l.on && l.ready > 0 && l.drops === 0)) ?? null;
  }
  if (isStatePool(campaign) && (!current.on || current.ready === 0)) {
    const stocked = lines.filter(l => isStatePool(l.id) && l.on && l.ready > 0);
    const ordinary = stocked.filter(l => typeOf(l.id) !== "BEN");
    const eligible = (ordinary.length ? ordinary : stocked).filter(l => !tried.includes(l.id));
    return pickLine(type, eligible) ?? eligible.sort((a, b) =>
      Number(typeOf(b.id) === "VET") - Number(typeOf(a.id) === "VET") ||
      lineScore(b) - lineScore(a) || b.ready - a.ready)[0]?.id ?? null;
  }
  // When nothing is dialing, try a fresh same-type queue once per sitting,
  // even if nobody has had a connection elsewhere yet.
  if (isStatePool(campaign) && current.live10 === 0 && now - readySince >= 60_000 &&
      (current.dialed10 === 0 || current.dialed10 >= 15)) {
    const fresh = lines.filter(l => isStatePool(l.id) && l.drops === 0 && l.ready >= 20 &&
      (l.live10 > 0 || l.dials === 0 || (current.dialed10 === 0 && l.dialed10 > 0 && l.dialed10 < 15)));
    const next = pickLine(type, fresh, [campaign, ...tried]);
    if (next) return next;
  }
  // Leave a stocked queue only for an assigned line with stronger recent evidence of reaching people.
  const candidates = !current.on || current.ready === 0 ? lines : lines.filter(l =>
    l.live10 > 0 && l.dialed10 > 0 && l.live10 / l.dialed10 > current.live10 / Math.max(1, current.dialed10));
  const avoid = [campaign, ...tried];
  const sameType = pickLine(type, isStatePool(campaign) ? candidates.filter(l => isStatePool(l.id)) : candidates, avoid);
  if (sameType || type !== "VET" || stateOf(campaign) === "US") return sameType;
  // A one-state seat may have no other Veterans line. Try an assigned same-state
  // alternative once, without treating an untested pool as a measured winner.
  const dry = !current.on || current.ready === 0;
  if (!dry && now - readySince < 45_000) return null;
  const alternatives = lines.filter(l => stateOf(l.id) === stateOf(campaign) &&
    ["FEX", "GEN"].includes(typeOf(l.id) ?? "") && l.on && l.ready > 0 &&
    !avoid.includes(l.id) && l.drops === 0 &&
    (dry || (l.dials === 0 && l.ready >= 20) || candidates.includes(l)));
  // Break a cold-start tie in favor of the screened Final Expense queue.
  return alternatives.sort((a, b) => lineScore(b) - lineScore(a) ||
    Number(typeOf(b.id) === "FEX") - Number(typeOf(a.id) === "FEX") || b.ready - a.ready)[0]?.id ?? null;
}

/** Compare all assigned state lines for the new type. Shared lines are a fallback. */
export function typeTarget(_campaign: string, type: string, lines: readonly DialLine[], refused: readonly string[] = []): string | null {
  return pickLine(type, lines.filter(l => stateOf(l.id) !== "US"), refused) ?? pickLine(type, lines, refused);
}

/** The type part of a state line id (GXAZFEX -> FEX); null for the test and pool lines. */
export const lineType = typeOf;
export const isStatePool = (id: string) => /^GX(?!US)[A-Z]{2}(VET|FEX|GEN|BEN)$/.test(id);

/**
 * When the agent's current quiet stretch began: the later of Start, the moment they last went Ready (after a call or a
 * pause), and the last live person the dialer sent them.
 */
export function readySinceOf(runAt: number, statusAt: number, recent: readonly { at: number; k: PulseKind }[] | undefined): number {
  const lastLive = (recent ?? []).reduce((m, e) => (e.k === "you" ? Math.max(m, e.at * 1000) : m), 0);
  return Math.max(runAt, statusAt, lastLive);
}
