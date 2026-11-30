import { describe, expect, it } from "vitest";
import { ageDays, dueForOnboarding, groupOnboardingOwners, needsRecovery, nextOnboardingAction, summarizeOnboarding,
  type OnboardingAgent } from "@/lib/ownerOnboarding";

const today = "2026-11-29";
function agent(props: Partial<OnboardingAgent> = {}): OnboardingAgent {
  return {
    id: "a", name: "Agent", owner_id: "owner", owner_name: "Owner", leg_id: "leg", owner_comp: 70,
    active: true, license: "licensed", has_states: true, stage: "At MGN", mgn_match: true,
    record_day: "2026-11-20", hire_day: "2026-11-27", intake_at: "2026-11-27T21:00:00Z",
    first_posted: null, days_to_first: null, deals_30d: 0, contracted: false, ...props,
  } as OnboardingAgent;
}

describe("master onboarding", () => {
  it("treats reported MGN handoff as a distinct stage and escalates conflicting rows", () => {
    expect(nextOnboardingAction(agent({ stage: "Sent to Ethos", mgn_sent: true }), today).text)
      .toBe("Verify carrier approval or portal access");
    expect(nextOnboardingAction(agent({ mgn_conflict: true }), today).text).toContain("Verify identity");
  });

  it("uses Phoenix dates for stalls and scheduled follow-ups", () => {
    expect(ageDays(today, "2026-11-29T04:45:00Z")).toBe(1);
    expect(ageDays(today, "infinity")).toBeNull();
    expect(dueForOnboarding(agent(), today)).toBe(true);
    expect(dueForOnboarding(agent({ follow_up_on: "2026-12-01" }), today)).toBe(false);
    expect(dueForOnboarding(agent({ follow_up_on: today, stage: "Producing" }), today)).toBe(true);
  });

  it("keeps newly contracted hires in activation and recovers quiet licensed holders", () => {
    expect(needsRecovery(agent({ contracted: true, stage: "Contracted" }), today)).toBe(false);
    expect(needsRecovery(agent({ contracted: true, stage: "Dormant", first_posted: "2026-10-01" }), today)).toBe(true);
    expect(needsRecovery(agent({ contracted: true, active: false, license: "pending" }), today)).toBe(false);
  });

  it("counts unique verified legs and computes the median from deals after confirmed hires", () => {
    const agents = [
      agent({ days_to_first: 0, field_day: today, field_due: today, contracted: true }),
      agent({ id: "b", days_to_first: 3 }),
      agent({ id: "c", leg_id: "other", hire_day: null, first_posted: today }),
    ];
    expect(groupOnboardingOwners(agents)[0].legs).toBe(2);
    expect(summarizeOnboarding(agents, today)).toMatchObject({ hires: 2, firstDeals: 2, fieldOnTime: 1, median: 1.5, contracted: 1 });
  });
});
