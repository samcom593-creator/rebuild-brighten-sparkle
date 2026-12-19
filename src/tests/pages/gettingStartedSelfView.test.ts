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
});
