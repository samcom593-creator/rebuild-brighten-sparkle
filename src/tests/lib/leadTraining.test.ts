import { describe, expect, it } from "vitest";
import { groupRecipients, needsLeads, packFilters, sendBlocker, type LeadTrainingAgent } from "@/lib/leadTraining";

const agent = (over: Partial<LeadTrainingAgent>): LeadTrainingAgent => ({
  user_id: "u", name: "Agent", group_key: "licensed", checked_in_at: "2026-12-09T19:00:00Z", live_leads: 0, unworked: 0,
  view_paused: false, hold_reason: null, can_receive: true, states: [], ...over,
});

describe("lead training sends", () => {
  it("builds the same filter Lead Manager sends, with states only when the group uses them", () => {
    expect(packFilters({ tiers: ["A", "B"], use_states: true }, { states: ["AZ", "CA"] }))
      .toEqual({ sort: "tier", exclude_dnc: true, exclude_resold: true, tiers: ["A", "B"], states: ["AZ", "CA"] });
    expect(packFilters({ tiers: [], use_states: true }, { states: [] })).toEqual({ sort: "tier", exclude_dnc: true, exclude_resold: true });
    expect(packFilters({ tiers: ["A"], use_states: false }, { states: ["AZ"] })).not.toHaveProperty("states");
  });
  it("sends a group only to agents who need leads and can receive them", () => {
    const agents = [
      agent({ user_id: "empty" }),
      agent({ user_id: "full", unworked: 300 }),
      agent({ user_id: "held", hold_reason: "200 worked since last sale" }),
      agent({ user_id: "gone", can_receive: false }),
      agent({ user_id: "paused", view_paused: true, unworked: 10 }),
      agent({ user_id: "new", group_key: "unlicensed" }),
    ];
    expect(groupRecipients(agents, "licensed").map(a => a.user_id)).toEqual(["empty", "paused"]);
    expect(groupRecipients(agents, "unlicensed").map(a => a.user_id)).toEqual(["new"]);
    expect(needsLeads({ unworked: 24 })).toBe(true);
    expect(needsLeads({ unworked: 25 })).toBe(false);
    expect(sendBlocker({ can_receive: true, hold_reason: "x" })).toBe("On hold: x");
  });
});
