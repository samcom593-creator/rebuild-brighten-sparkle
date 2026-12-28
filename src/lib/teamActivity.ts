/**
 * Who on the roster is really on the team.
 *
 * Owner, 2026-12-09: the hierarchy showed 100+ people, most of whom had done nothing in two months.
 * The roster itself is unchanged: nobody is deactivated or removed here. This module only decides
 * what the team list and the team map show by default.
 *
 *   active  a sale in the last 60 days, or on the site in the last 14 (crm_agent_activity; tightened
 *           the same day: a sign-in weeks ago no longer counts as being on the team)
 *   new     added in the last 60 days and has not started
 *   quiet   the rest
 */
import type { RosterRow } from "@/lib/teamRoster";

export type ActivityState = "active" | "new" | "quiet";
export type ActivityFilter = ActivityState | "all";
export interface AgentActivity { agent_id: string; last_active_at: string | null; activity_state: ActivityState }

export const ACTIVE_WINDOW_DAYS = 60;
const DAY_MS = 86_400_000;

const within = (iso: string | null | undefined, nowMs: number): boolean => {
  if (!iso) return false;
  const at = Date.parse(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  return Number.isFinite(at) && nowMs - at <= ACTIVE_WINDOW_DAYS * DAY_MS;
};

/**
 * One person's state. The roster folds a merged duplicate into its real person, so a sale posted
 * under the duplicate shows on the row's own last_posted_date and still counts.
 */
export function activityStateOf(row: RosterRow, byAgent: ReadonlyMap<string, AgentActivity>, nowMs: number): ActivityState {
  const known = byAgent.get(row.agent_id);
  if (known?.activity_state === "active" || within(row.last_posted_date, nowMs)) return "active";
  if (known) return known.activity_state;
  return within(row.created_at, nowMs) ? "new" : "quiet";
}

export interface RosterActivity {
  stateById: Map<string, ActivityState>;
  counts: Record<ActivityState, number>;
}

export function rosterActivity(rows: readonly RosterRow[], byAgent: ReadonlyMap<string, AgentActivity>, nowMs: number): RosterActivity {
  const stateById = new Map<string, ActivityState>();
  const counts: Record<ActivityState, number> = { active: 0, new: 0, quiet: 0 };
  for (const row of rows) {
    const state = activityStateOf(row, byAgent, nowMs);
    stateById.set(row.agent_id, state);
    counts[state] += 1;
  }
  return { stateById, counts };
}

/** The list: exactly the people in the chosen state. */
export function rosterForList<T extends { row: RosterRow }>(members: readonly T[], stateById: ReadonlyMap<string, ActivityState>, filter: ActivityFilter): T[] {
  if (filter === "all") return [...members];
  return members.filter((member) => stateById.get(member.row.agent_id) === filter);
}

/**
 * The map: the people in the chosen state, plus anyone above them who is needed to keep the branch
 * attached. A quiet upline with an active recruit stays on the map (the page marks them quiet), so
 * the recruit does not float loose at the top.
 */
export function rosterForMap(rows: readonly RosterRow[], stateById: ReadonlyMap<string, ActivityState>, filter: ActivityFilter): RosterRow[] {
  if (filter === "all") return [...rows];
  const byId = new Map(rows.map((row) => [row.agent_id, row] as const));
  const keep = new Set<string>();
  for (const row of rows) {
    if (stateById.get(row.agent_id) !== filter) continue;
    let cursor: RosterRow | undefined = row;
    const walked = new Set<string>();
    while (cursor && !walked.has(cursor.agent_id)) {
      walked.add(cursor.agent_id);
      keep.add(cursor.agent_id);
      cursor = cursor.manager_id && cursor.manager_id !== cursor.agent_id ? byId.get(cursor.manager_id) : undefined;
    }
  }
  return rows.filter((row) => keep.has(row.agent_id));
}

/** How many of a person's direct reports are active. This is what "building" means on the map. */
export function activeDirectCounts(rows: readonly RosterRow[], stateById: ReadonlyMap<string, ActivityState>): Map<string, number> {
  const ids = new Set(rows.map((row) => row.agent_id));
  const counts = new Map<string, number>();
  for (const row of rows) {
    const parent = row.manager_id;
    if (!parent || parent === row.agent_id || !ids.has(parent)) continue;
    if (stateById.get(row.agent_id) !== "active") continue;
    counts.set(parent, (counts.get(parent) ?? 0) + 1);
  }
  return counts;
}

export interface LegTotal { people: number; active: number; alp: number }

/**
 * Each person's whole leg: themselves plus everyone under them, at any depth (owner, 2026-12-09:
 * "so I can start to see how my legs are building out"). `alp` adds up month-to-date posted premium.
 * A loop in manager_id is cut where it closes, so a bad row cannot hang the page.
 */
export function legTotals(rows: readonly RosterRow[], stateById?: ReadonlyMap<string, ActivityState>): Map<string, LegTotal> {
  const ids = new Set(rows.map((row) => row.agent_id));
  const children = new Map<string, RosterRow[]>();
  for (const row of rows) {
    const parent = row.manager_id;
    if (!parent || parent === row.agent_id || !ids.has(parent)) continue;
    children.set(parent, [...(children.get(parent) ?? []), row]);
  }
  const out = new Map<string, LegTotal>();
  const visit = (row: RosterRow, path: Set<string>): LegTotal => {
    const done = out.get(row.agent_id);
    if (done) return done;
    const alp = Number(row.mtd_alp);
    const total: LegTotal = { people: 1, active: stateById?.get(row.agent_id) === "active" ? 1 : 0, alp: Number.isFinite(alp) ? alp : 0 };
    path.add(row.agent_id);
    for (const child of children.get(row.agent_id) ?? []) {
      if (path.has(child.agent_id)) continue;
      const leg = visit(child, path);
      total.people += leg.people; total.active += leg.active; total.alp += leg.alp;
    }
    path.delete(row.agent_id);
    out.set(row.agent_id, total);
    return total;
  };
  for (const row of rows) visit(row, new Set());
  return out;
}
