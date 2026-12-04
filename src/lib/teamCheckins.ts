import { onTeam, type TeamMember } from "@/lib/teamList";
import { num } from "@/lib/teamRoster";

export interface TeamDeadline {
  key: string;
  agent_id: string;
  name: string;
  action: string;
  due_on: string;
  source: string;
  can_complete: boolean;
}

export interface TeamCheckin {
  id: string;
  created_at: string;
  commitment: string;
  due_on: string;
  transcript_url: string | null;
  completed_at: string | null;
  can_edit: boolean;
}

export interface TeamCheckinWorkspace {
  today: string;
  open_count: number;
  due_count: number;
  deadlines: TeamDeadline[];
  history: TeamCheckin[];
  recent_checkins: Array<{agent_id: string; last_checkin: string | null; high_risk?: boolean}>;
}

export const FIREFLIES_HOME = "https://app.fireflies.ai/";

export function firefliesTranscriptUrl(input: string) {
  try {
    const url = new URL(input.trim());
    return url.origin === new URL(FIREFLIES_HOME).origin && url.pathname.startsWith("/view/") &&
      url.pathname.length > "/view/".length && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function checkinTeam(agentId: string, members: readonly TeamMember[]) {
  const children = new Map<string, TeamMember[]>();
  for (const member of members) {
    const parent = member.row.manager_id;
    if (!parent) continue;
    const group = children.get(parent) ?? [];
    group.push(member);
    children.set(parent, group);
  }

  const direct = children.get(agentId) ?? [];
  const visited = new Set([agentId]);
  const roster: TeamMember[] = [];
  const queue = [...direct];
  for (let index = 0; index < queue.length; index++) {
    const member = queue[index];
    const id = member.row.agent_id;
    if (visited.has(id)) continue;
    visited.add(id);
    if (onTeam(member.row)) roster.push(member);
    for (const child of children.get(id) ?? []) queue.push(child);
  }

  return {
    direct: direct.filter((member) => member.row.agent_id !== agentId && onTeam(member.row)).length,
    roster: roster.sort((a, b) => num(b.row.l30_alp) - num(a.row.l30_alp) ||
      (a.row.full_name ?? "").localeCompare(b.row.full_name ?? "")),
    deals: roster.reduce((sum, member) => sum + num(member.row.l30_deals), 0),
    ap: roster.reduce((sum, member) => sum + num(member.row.l30_alp), 0),
  };
}

export function checkinNextAction({ row, profile }: TeamMember, leadsTeam: boolean) {
  if (!onTeam(row)) return "Confirm availability and carrier standing before planning a return.";
  if (row.license_status !== "licensed") {
    return "Confirm the next licensing milestone and put a date on it.";
  }
  if (profile && !profile.ethos_back && !profile.carriers.some((carrier) => carrier.active) && !row.contracts_active) {
    return profile.ethos_requested
      ? "Verify the carrier response and agree on a follow-up date."
      : "Confirm the carrier and agree on a date to submit contracting.";
  }
  if (leadsTeam) return "Review each producer, clear the oldest deadline, and agree on one team commitment.";
  if (!row.first_posted_date) return "Book the next field block and agree on a first-deal target.";
  if (num(row.l30_deals) === 0) return "Find what stopped production and agree on a return-to-field date.";
  return "Review the last 30 days and agree on the next production commitment.";
}
