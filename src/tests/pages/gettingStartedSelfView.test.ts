import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ONBOARDING_VIDEO } from "@/lib/onboardingMedia";

const page = readFileSync("src/pages/GettingStarted.tsx", "utf8");

describe("Getting Started self-view", () => {
  it("sends the welcome step to the onboarding briefing, not the recruiting film", () => {
    expect(ONBOARDING_VIDEO.path).toBe("/welcome");
    const step = page.split("\n").find((line) => line.includes('key: "watched_welcome_video"')) ?? "";
    expect(step).toContain("href: ONBOARDING_VIDEO.path");
    expect(step).toContain("welcome briefing");
    expect(page).not.toContain('"/vsl"');
  });

  it("never shows an agent the staff tracker board when their row is missing", () => {
    expect(page).not.toContain("progressRows.length === 1");
    expect(page).toContain("!canViewAll && progressRows.length === 0");
    expect(page).toContain("Your checklist is being set up.");
    expect(page).toContain("!canViewAll && myAgentIdLoading");
    // The agent branches come before the staff board's header.
    expect(page.indexOf("Your checklist is being set up.")).toBeLessThan(page.indexOf('title="Getting Started Tracker"\n        subtitle="Post-signup onboarding progress for every agent \u2014'));
  });

  it("never labels the agent Inactive in their own view", () => {
    expect(page).toContain('p.current_stage !== "inactive"');
    expect(page).not.toContain("{STAGE_META[p.current_stage as Stage].label}");
  });
});
