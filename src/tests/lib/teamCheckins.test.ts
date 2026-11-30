import { describe, expect, it } from "vitest";
import { checkinNextAction, checkinTeam, firefliesTranscriptUrl } from "@/lib/teamCheckins";
import { rosterRow } from "@/tests/helpers/teamRosterFixtures";
import { dropOffRisk, type TeamMember } from "@/lib/teamList";
import type { RosterRow } from "@/lib/teamRoster";

const member = (row: Partial<RosterRow>): TeamMember => ({ row: rosterRow(row), facts: null });

describe("team check-ins", () => {
  it("rolls up visible downlines once, keeps personal production out of team totals and skips inactive seats", () => {
    const team = checkinTeam("root", [
      member({agent_id: "root", manager_id: "m2", l30_alp: 9000, l30_deals: 8}),
      member({agent_id: "m1", manager_id: "root", status: "inactive", l30_alp: 4000, l30_deals: 4}),
      member({agent_id: "m2", manager_id: "m1", l30_alp: "1200", l30_deals: 2}),
      member({agent_id: "a3", manager_id: "root", l30_alp: 300, l30_deals: 1}),
    ]);
    expect(team.direct).toBe(1);
    expect(team.roster.map(({row}) => row.agent_id)).toEqual(["m2", "a3"]);
    expect([team.ap, team.deals]).toEqual([1500, 3]);
  });

  it("keeps the next action tied to licensing, first production, team leadership or an exited agent", () => {
    expect(checkinNextAction(member({license_status: "pending"}), false)).toContain("licensing milestone");
    expect(checkinNextAction(member({first_posted_date: null}), false)).toContain("first-deal target");
    expect(checkinNextAction(member({first_posted_date: "2026-11-20"}), true)).toContain("team commitment");
    expect(checkinNextAction(member({status: "inactive"}), false)).toContain("planning a return");
  });

  it("resets the drop-off clock after a recent check-in", () => {
    const person = member({ license_status: "pending", last_contacted_at: "2026-11-01T12:00:00Z" });
    expect(dropOffRisk(person, "2026-11-30").level).toBe("high");
    expect(dropOffRisk({ ...person, lastCheckin: "2026-11-30T20:00:00Z" }, "2026-11-30").level).toBe("none");
  });

  it("accepts only a Fireflies transcript view link", () => {
    expect(firefliesTranscriptUrl(" https://app.fireflies.ai/view/meeting::abc ")).toBe("https://app.fireflies.ai/view/meeting::abc");
    expect(firefliesTranscriptUrl("https://app.fireflies.ai.evil.test/view/abc")).toBeNull();
    expect(firefliesTranscriptUrl("https://app.fireflies.ai/")).toBeNull();
    expect(firefliesTranscriptUrl("javascript:alert(1)")).toBeNull();
  });
});
