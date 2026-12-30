import { isDialablePhone, nationalDigits } from "@/lib/phone";
import { ageDays, nextOnboardingAction, phoenixDay, type OnboardingAgent } from "@/lib/ownerOnboarding";

/**
 * Call now, "My agents" lane (2026-12-09). The same one-person screen, for people already
 * on the team who are not selling yet.
 *
 * Why: on 2026-12-09 the roster held 102 active licensed agents and 13 had posted a deal in
 * the last 30 days. 40 were contracted and had never sold, 34 of those hired inside the last
 * 30 days, and 32 had never had an owner check-in. The owner onboarding page listed all of it
 * and nobody had ever logged a contact there. This lane puts one agent on screen, licensed
 * and closest to a first deal first, and one tap records the check-in through
 * owner_log_onboarding_contact().
 *
 * Pure: who is stuck where, the order, the counts and what each tap records.
 */

/** Agents with a posted deal in the last 30 days that fills the goal bar. */
export const SELLING_AGENT_GOAL = 30;

export const TEAM_TIERS = ["first_deal", "quiet", "not_contracted", "finishing_licence", "not_licensed"] as const;
export type TeamTier = (typeof TEAM_TIERS)[number];

export const TEAM_TIER_LABEL: Record<TeamTier, string> = {
  first_deal: "Licensed · contracted · no first deal",
  quiet: "Licensed · sold before · quiet 30 days",
  not_contracted: "Licensed · not contracted yet",
  finishing_licence: "Finished the course · needs the exam",
  not_licensed: "Not licensed yet",
};

/** Where an active agent is stuck, or null when they are selling (or not active). */
export function teamTierOf(agent: OnboardingAgent): TeamTier | null {
  if (!agent.active) return null;
  if (agent.deals_30d > 0) return null;
  if (agent.license !== "licensed") {
    return agent.license_step === "finished_course" || agent.license_step === "course_purchased"
      ? "finishing_licence"
      : "not_licensed";
  }
  if (agent.first_posted) return "quiet";
  return agent.contracted || agent.on_ethos ? "first_deal" : "not_contracted";
}

export interface AgentContact {
  phone: string | null;
  state: string | null;
  /** False when the agent has no Galaxy login: no step guide and no onboarding email reaches them. Null when not known. */
  hasLogin?: boolean | null;
}

export interface TeamQueueItem {
  agent: OnboardingAgent;
  tier: TeamTier;
  phone: string | null;
  state: string | null;
  /** False when they have no Galaxy login yet: the call is the only thing that reaches them. */
  hasLogin: boolean | null;
  /** What to get done on this call, from the same rules the onboarding page uses. */
  ask: string;
}

/** How owner_onboarding_dashboard() labels a check-in a person logged. */
const MANUAL_CONTACT = "Manual contact";

/**
 * When a person last logged a check-in with this agent. Automated emails and texts do not
 * count (the dashboard's last_touch_at includes them): an agent who got a welcome email this
 * morning has still not been called.
 */
export function lastCheckInAt(agent: Pick<OnboardingAgent, "communications">): string | null {
  let latest: string | null = null;
  let latestMs = -Infinity;
  for (const record of agent.communications ?? []) {
    if (record.kind !== MANUAL_CONTACT) continue;
    const ms = Date.parse(record.at);
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms;
      latest = record.at;
    }
  }
  return latest;
}

function touchedOn(agent: OnboardingAgent, today: string): boolean {
  return phoenixDay(lastCheckInAt(agent)) === today;
}

/**
 * True when the most recent phone check-in said this exact number is wrong. The agent stays
 * out of the queue until a different number is on file, so the same dead number is not
 * served again tomorrow.
 */
export function numberMarkedWrong(agent: Pick<OnboardingAgent, "communications">, phone: string | null | undefined): boolean {
  const digits = nationalDigits(phone);
  if (!digits) return false;
  let last: OnboardingAgent["communications"][number] | null = null;
  let lastMs = -Infinity;
  for (const record of agent.communications ?? []) {
    if (record.kind !== MANUAL_CONTACT || record.channel !== "Phone") continue;
    const ms = Date.parse(record.at);
    if (Number.isFinite(ms) && ms > lastMs) {
      lastMs = ms;
      last = record;
    }
  }
  return last !== null && last.status === "Bad contact" && (last.note ?? "").replace(/\D/g, "").includes(digits);
}

/** A number on file that can be dialled and has not been marked wrong. */
function callable(agent: OnboardingAgent, contact: AgentContact | undefined): contact is AgentContact {
  return Boolean(contact) && isDialablePhone(contact?.phone) && !numberMarkedWrong(agent, contact?.phone);
}

const TIER_RANK: Record<TeamTier, number> = Object.fromEntries(TEAM_TIERS.map((t, i) => [t, i])) as Record<TeamTier, number>;

function startDay(agent: OnboardingAgent): string {
  return agent.hire_day ?? agent.record_day ?? "";
}

export interface TeamQueueOptions {
  /** Checked in on this session: out of the queue until the next load confirms it. */
  done?: ReadonlySet<string>;
  /** Skipped this session: kept, but moved behind everyone else. */
  skipped?: ReadonlySet<string>;
}

/**
 * The calling order for the team. Only people with a number that can be dialled and has not
 * been marked wrong, not already checked in on today by a person. Licensed and closest to a first deal first; inside a group
 * the newest hire first (a new agent who hears nothing in week one is the one who leaves),
 * except quiet producers, who go by most recent sale.
 */
export function buildTeamQueue(
  agents: readonly OnboardingAgent[],
  contacts: ReadonlyMap<string, AgentContact>,
  today: string,
  options: TeamQueueOptions = {},
): TeamQueueItem[] {
  const done = options.done ?? new Set<string>();
  const skipped = options.skipped ?? new Set<string>();
  const items: TeamQueueItem[] = [];
  for (const agent of agents) {
    const tier = teamTierOf(agent);
    if (!tier || done.has(agent.id) || touchedOn(agent, today)) continue;
    const contact = contacts.get(agent.id);
    if (!callable(agent, contact)) continue;
    items.push({
      agent, tier, phone: contact.phone, state: contact.state, hasLogin: contact.hasLogin ?? null,
      ask: nextOnboardingAction(agent, today).text,
    });
  }
  return items.sort((a, b) => {
    const skipA = skipped.has(a.agent.id) ? 1 : 0;
    const skipB = skipped.has(b.agent.id) ? 1 : 0;
    if (skipA !== skipB) return skipA - skipB;
    if (a.tier !== b.tier) return TIER_RANK[a.tier] - TIER_RANK[b.tier];
    if (a.tier === "quiet") return (b.agent.last_posted ?? "").localeCompare(a.agent.last_posted ?? "");
    return startDay(b.agent).localeCompare(startDay(a.agent));
  });
}

export interface TeamCounts {
  /** Active agents with a posted deal in the last 30 days. The number to take to 30. */
  selling: number;
  /** Active, not selling. */
  stuck: number;
  stuckLicensed: number;
  byTier: Record<TeamTier, number>;
  /** Stuck with no number on file that can be dialled, or with a number marked wrong. */
  stuckNoPhone: number;
  /** Stuck agents somebody checked in on today (Phoenix day). */
  checkedToday: number;
  /** Stuck, licensed, and with no Galaxy login at all. */
  licensedNoLogin: number;
}

export function teamCounts(
  agents: readonly OnboardingAgent[],
  contacts: ReadonlyMap<string, AgentContact>,
  today: string,
  done: ReadonlySet<string> = new Set(),
): TeamCounts {
  const byTier = Object.fromEntries(TEAM_TIERS.map((t) => [t, 0])) as Record<TeamTier, number>;
  const out: TeamCounts = { selling: 0, stuck: 0, stuckLicensed: 0, byTier, stuckNoPhone: 0, checkedToday: 0, licensedNoLogin: 0 };
  for (const agent of agents) {
    if (!agent.active) continue;
    if (agent.deals_30d > 0) {
      out.selling += 1;
      continue;
    }
    const tier = teamTierOf(agent);
    if (!tier) continue;
    out.stuck += 1;
    out.byTier[tier] += 1;
    if (agent.license === "licensed") out.stuckLicensed += 1;
    if (agent.license === "licensed" && contacts.get(agent.id)?.hasLogin === false) out.licensedNoLogin += 1;
    if (!callable(agent, contacts.get(agent.id))) out.stuckNoPhone += 1;
    if (done.has(agent.id) || touchedOn(agent, today)) out.checkedToday += 1;
  }
  return out;
}

export const TEAM_TAPS = ["moving", "stuck", "no_answer", "voicemail", "wrong_number", "out"] as const;
export type TeamTap = (typeof TEAM_TAPS)[number];

export interface TeamTapDefinition {
  tap: TeamTap;
  label: string;
  detail: string;
  /** Ends the relationship: ask once before saving. */
  confirm: boolean;
  /** They picked up. */
  reached: boolean;
}

export const TEAM_TAP_DEFINITIONS: readonly TeamTapDefinition[] = [
  { tap: "moving", label: "On it", detail: "Reached, doing the step", confirm: false, reached: true },
  { tap: "stuck", label: "Stuck", detail: "Reached, needs help", confirm: false, reached: true },
  { tap: "no_answer", label: "No answer", detail: "Try again tomorrow", confirm: false, reached: false },
  { tap: "voicemail", label: "Left voicemail", detail: "Try again tomorrow", confirm: false, reached: false },
  { tap: "wrong_number", label: "Wrong number", detail: "Number is bad", confirm: false, reached: false },
  { tap: "out", label: "They are out", detail: "Not coming back", confirm: true, reached: true },
] as const;

export function teamTapDefinition(tap: TeamTap): TeamTapDefinition {
  return TEAM_TAP_DEFINITIONS.find((d) => d.tap === tap) ?? TEAM_TAP_DEFINITIONS[0];
}

export interface TeamTapPlan {
  /** onboarding_contact_events.channel */
  channel: "Phone";
  /** onboarding_contact_events.outcome */
  outcome: "Reached" | "No reply" | "Bad contact" | "Declined";
  /** 1 to 500 characters: the database refuses an empty note. */
  note: string;
}

const NOTE_MAX = 500;

/** The check-in one tap records: the outcome, plus a note that says what the call was about. */
export function planForTeamTap(tap: TeamTap, item: Pick<TeamQueueItem, "ask" | "tier" | "phone">, extraNote = ""): TeamTapPlan {
  const where = TEAM_TIER_LABEL[item.tier];
  const base: Record<TeamTap, Pick<TeamTapPlan, "outcome" | "note">> = {
    moving: { outcome: "Reached", note: `Reached. On it: ${item.ask}.` },
    stuck: { outcome: "Reached", note: `Reached. Stuck, needs help: ${item.ask}.` },
    no_answer: { outcome: "No reply", note: `No answer. (${where})` },
    voicemail: { outcome: "No reply", note: `Left a voicemail. (${where})` },
    // The number goes in the note: numberMarkedWrong() reads it back to keep this number out of the queue.
    wrong_number: { outcome: "Bad contact", note: `Wrong number: ${nationalDigits(item.phone) ?? "none on file"}.` },
    out: { outcome: "Declined", note: "Says they are out." },
  };
  const extra = extraNote.trim();
  const note = (extra ? `${base[tap].note} ${extra}` : base[tap].note).replace(/\.\./g, ".").slice(0, NOTE_MAX);
  return { channel: "Phone", outcome: base[tap].outcome, note };
}

/** "Hired 12 days ago", from the hire day or the day the record was made. */
export function hiredAgo(agent: Pick<OnboardingAgent, "hire_day" | "record_day">, today: string): string {
  const days = ageDays(today, agent.hire_day ?? agent.record_day);
  if (days === null) return "Hire date unknown";
  if (days === 0) return "Hired today";
  if (days === 1) return "Hired yesterday";
  // timeago-allow: ageDays() clamps at zero, so a future date reads as today, never negative.
  if (days < 60) return `Hired ${days} days ago`;
  return `Hired ${Math.floor(days / 30)} months ago`;
}

/** "Nobody has checked in", "Last check-in today", "Last check-in 6 days ago". A person's check-in, not an automated email. */
export function lastTouch(agent: Pick<OnboardingAgent, "communications">, today: string): string {
  const days = ageDays(today, lastCheckInAt(agent));
  if (days === null) return "Nobody has checked in";
  if (days === 0) return "Last check-in today";
  if (days === 1) return "Last check-in yesterday";
  // timeago-allow: ageDays() clamps at zero, so a future date reads as today, never negative.
  return `Last check-in ${days} days ago`;
}

export function teamOpenerFor(item: Pick<TeamQueueItem, "tier" | "agent">, caller = "Sam"): string {
  const name = item.agent.name.trim().split(/\s+/)[0] || "there";
  switch (item.tier) {
    case "first_deal":
      return `${name}, it's ${caller}. You're contracted and ready. What's between you and your first deal this week?`;
    case "quiet":
      return `${name}, it's ${caller}. You've written business before. What happened these last few weeks?`;
    case "not_contracted":
      return `${name}, it's ${caller}. You're licensed, so let's get your contracting finished today. Where did it stop?`;
    case "finishing_licence":
      return `${name}, it's ${caller}. You finished the course. When is your exam?`;
    case "not_licensed":
      return `${name}, it's ${caller}. Checking in on your licence. Where are you at with the course?`;
  }
}

/** What team_call_floor() sends a team lead for each agent: the lane's fields and nothing about pay. */
export type TeamFloorAgent = Pick<OnboardingAgent, "id" | "name"> & Partial<OnboardingAgent>;

/**
 * A full agent record from a team lead's row. What a team lead is not sent (pay, the carrier
 * sheet, the owner's follow-up) gets a neutral value, so the owner-only checks in
 * nextOnboardingAction() never fire for them.
 */
export function toTeamAgent(row: TeamFloorAgent): OnboardingAgent {
  const base: OnboardingAgent = {
    id: row.id, name: row.name, owner_id: "", owner_name: "", owner_comp: null, leg_id: null, leg_name: null,
    manager_name: null, ethos_agency: null, comp: null, active: false, can_follow_up: false, leader: false,
    license: "", license_step: null, has_states: false, stage: "Licensing", contracted: false, on_ethos: false,
    carrier_complete: false, hierarchy_conflict: false, hierarchy_gap: false, mgn_match: false, mgn_conflict: false,
    mgn_sent: false, mgn_unknown: false, mgn_comp: null, mgn_comp_differs: false, mgn_upline_differs: false,
    mgn_updates: 0, mgn_rows: 0, intake_at: null, intake_status: null, review_reason: null, delivery_state: null,
    delivery_at: null, contracted_at: null, contract_sent_at: null, carriers: [], hire_day: null, field_due: null,
    field_day: null, deal_due: null, hire_first_deal: null, first_posted: null, last_posted: null, paid_day: null,
    days_to_first: null, deals_30d: 0, ap_30d: 0, training_complete: null, lead_grant_at: null, slack_joined_at: null,
    onboarding_completed_at: null, communications: [], last_touch_at: null, follow_up_on: null, follow_up_note: null,
    record_day: "",
  };
  return { ...base, ...row, communications: Array.isArray(row.communications) ? row.communications : [] };
}

/** The text that carries an agent's personal login link. Sent from the caller's own phone. */
export function loginLinkText(agentName: string, caller: string, url: string, brand = "Galaxy"): string {
  const name = agentName.trim().split(/\s+/)[0] || "Hi";
  return `${name}, it's ${caller}. Here is your ${brand} login link. It takes 2 minutes: ${url}`;
}

/** Why team_issue_agent_login_link() would not make a link, in words. */
export function loginLinkRefusal(reason: string | null | undefined): string {
  switch (reason) {
    case "already_linked": return "They already have a login.";
    case "refused_privileged": return "This record has to be activated by the owner.";
    case "refused_inactive": return "This record is not active.";
    case "too_many_links": return "Too many links were made for this agent today.";
    default: return "This record cannot get a login link.";
  }
}
