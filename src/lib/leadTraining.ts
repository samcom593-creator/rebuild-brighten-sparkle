// Lead training check-in (Sam 2026-12-09): agents tap "I'm in lead training" on Home; the owner's
// Lead training page sees today's check-ins and sends each group its pack. Rules for the page live here.

export type LeadTrainingGroupKey = "licensed" | "unlicensed";
export type LeadPool = "dialer" | "marketing";

export type LeadTrainingStatus = { eligible: boolean; checked_in_at: string | null; unworked_leads: number };

export type LeadTrainingGroup = {
  group_key: LeadTrainingGroupKey;
  pool: LeadPool;
  pack_size: number;
  tiers: string[];
  use_states: boolean;
  updated_at: string;
};

export type LeadTrainingAgent = {
  user_id: string;
  name: string;
  group_key: LeadTrainingGroupKey;
  checked_in_at: string;
  live_leads: number;
  unworked: number;
  view_paused: boolean;
  hold_reason: string | null;
  can_receive: boolean;
  states: string[];
};

export type LeadTrainingBoard = { day: string; groups: LeadTrainingGroup[]; agents: LeadTrainingAgent[] };

export const GROUP_LABEL: Record<LeadTrainingGroupKey, string> = { licensed: "Licensed", unlicensed: "Not licensed yet" };
export const PACK_SIZES = [25, 50, 100, 200, 300] as const;
export const TIERS = ["S", "A", "B", "C", "D", "F"] as const;

/** Fewer unworked leads than this and the agent "needs leads". */
export const NEEDS_LEADS_BELOW = 25;
export const needsLeads = (agent: Pick<LeadTrainingAgent, "unworked">) => agent.unworked < NEEDS_LEADS_BELOW;

/** Why a send would be refused before it is tried, or null when it can go. */
export function sendBlocker(agent: Pick<LeadTrainingAgent, "can_receive" | "hold_reason">): string | null {
  if (!agent.can_receive) return "Can't receive leads (not an active agent on the roster)";
  if (agent.hold_reason) return `On hold: ${agent.hold_reason}`;
  return null;
}

/** The Lead Manager filter for one agent in one group. Same keys Lead Manager's form sends. */
export function packFilters(group: Pick<LeadTrainingGroup, "tiers" | "use_states">, agent: Pick<LeadTrainingAgent, "states">) {
  const filters: Record<string, unknown> = { sort: "tier", exclude_dnc: true, exclude_resold: true };
  if (group.tiers.length) filters.tiers = [...group.tiers];
  if (group.use_states && agent.states.length) filters.states = [...agent.states];
  return filters;
}

/** Agents a group's "Send to everyone" button reaches. */
export function groupRecipients(agents: LeadTrainingAgent[], group: LeadTrainingGroupKey) {
  return agents.filter(a => a.group_key === group && needsLeads(a) && !sendBlocker(a));
}

export function clockLabel(iso: string | null) {
  if (!iso) return "";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}
