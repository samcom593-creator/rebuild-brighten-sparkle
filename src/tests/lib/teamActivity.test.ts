import { describe, expect, it } from "vitest";
import { activeDirectCounts, activityStateOf, rosterActivity, rosterForList, rosterForMap, type AgentActivity } from "@/lib/teamActivity";
import type { RosterRow } from "@/lib/teamRoster";

const NOW = Date.parse("2026-12-09T18:00:00Z");
const row = (agent_id: string, over: Partial<RosterRow> = {}): RosterRow =>
  ({ agent_id, full_name: agent_id, manager_id: null, last_posted_date: null, created_at: "2026-01-01T00:00:00Z", ...over }) as RosterRow;
const known = (...items: AgentActivity[]) => new Map(items.map((item) => [item.agent_id, item] as const));

describe("teamActivity · who is really on the team", () => {
  it("takes the database's answer, and counts a sale folded in from a merged duplicate", () => {
    const byAgent = known(
      { agent_id: "a", last_active_at: "2026-12-08T00:00:00Z", activity_state: "active" },
      { agent_id: "q", last_active_at: "2026-08-01T00:00:00Z", activity_state: "quiet" },
      { agent_id: "twin", last_active_at: null, activity_state: "quiet" },
    );
    expect(activityStateOf(row("a"), byAgent, NOW)).toBe("active");
    expect(activityStateOf(row("q"), byAgent, NOW)).toBe("quiet");
    expect(activityStateOf(row("twin", { last_posted_date: "2026-11-20" }), byAgent, NOW)).toBe("active");
    expect(activityStateOf(row("twin", { last_posted_date: "2026-09-01" }), byAgent, NOW)).toBe("quiet");
  });

  it("calls a person the database did not answer for new inside 60 days and quiet after", () => {
    expect(activityStateOf(row("n", { created_at: "2026-11-25T00:00:00Z" }), known(), NOW)).toBe("new");
    expect(activityStateOf(row("o", { created_at: "2026-06-01T00:00:00Z" }), known(), NOW)).toBe("quiet");
  });

  it("counts each state once and filters the list to exactly that state", () => {
    const rows = [row("a"), row("n"), row("q")];
    const byAgent = known(
      { agent_id: "a", last_active_at: "2026-12-01T00:00:00Z", activity_state: "active" },
      { agent_id: "n", last_active_at: null, activity_state: "new" },
      { agent_id: "q", last_active_at: null, activity_state: "quiet" },
    );
    const activity = rosterActivity(rows, byAgent, NOW);
    expect(activity.counts).toEqual({ active: 1, new: 1, quiet: 1 });
    const members = rows.map((r) => ({ row: r }));
    expect(rosterForList(members, activity.stateById, "active").map((m) => m.row.agent_id)).toEqual(["a"]);
    expect(rosterForList(members, activity.stateById, "quiet").map((m) => m.row.agent_id)).toEqual(["q"]);
    expect(rosterForList(members, activity.stateById, "all")).toHaveLength(3);
  });

  it("keeps a quiet upline on the map when an active recruit sits under them, and drops a quiet branch", () => {
    const rows = [
      row("owner"), row("quietLead", { manager_id: "owner" }), row("seller", { manager_id: "quietLead" }),
      row("deadLead", { manager_id: "owner" }), row("deadRecruit", { manager_id: "deadLead" }),
    ];
    const stateById = new Map([["owner", "active"], ["quietLead", "quiet"], ["seller", "active"], ["deadLead", "quiet"], ["deadRecruit", "quiet"]] as const);
    expect(rosterForMap(rows, stateById, "active").map((r) => r.agent_id)).toEqual(["owner", "quietLead", "seller"]);
    expect(rosterForMap(rows, stateById, "all")).toHaveLength(5);
  });

  it("survives a reporting loop and a person who reports to themselves", () => {
    const rows = [row("x", { manager_id: "y" }), row("y", { manager_id: "x" }), row("self", { manager_id: "self" })];
    const stateById = new Map([["x", "active"], ["y", "quiet"], ["self", "active"]] as const);
    expect(rosterForMap(rows, stateById, "active").map((r) => r.agent_id).sort()).toEqual(["self", "x", "y"]);
  });

  it("counts a builder by active direct reports only", () => {
    const rows = [row("lead"), row("a1", { manager_id: "lead" }), row("a2", { manager_id: "lead" }), row("q1", { manager_id: "lead" }), row("solo")];
    const stateById = new Map([["lead", "active"], ["a1", "active"], ["a2", "active"], ["q1", "quiet"], ["solo", "active"]] as const);
    const counts = activeDirectCounts(rows, stateById);
    expect(counts.get("lead")).toBe(2);
    expect(counts.has("solo")).toBe(false);
  });
});
