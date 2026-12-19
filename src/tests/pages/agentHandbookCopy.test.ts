import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RESOURCE_ANSWERS } from "@/lib/resourceAnswers";

const handbook = readFileSync("src/pages/AgentHandbook.tsx", "utf8").replace(/^\s*\/\/.*$/gm, "");

describe("Agent Handbook", () => {
  it("is reachable from Resources, not an orphan route", () => {
    expect(RESOURCE_ANSWERS.some((a) => a.links.some((l) => l.to === "/dashboard/handbook"))).toBe(true);
    expect(readFileSync("src/App.tsx", "utf8")).toContain('path="/dashboard/handbook"');
  });

  it("carries no comp mechanics, strike penalties, termination steps or invented income targets", () => {
    expect(handbook).not.toMatch(/termination|probation|pay penalty|debit balance|three strikes/i);
    expect(handbook).not.toMatch(/FY%|advance|as-earned|override|claws? back/i);
    expect(handbook).not.toMatch(/\$\d|FYC|equity-share/i);
    expect(handbook).not.toMatch(/agentlink|ready ?mode|quoter/i);
    expect(handbook).not.toMatch(/\binactive\b/i);
    expect(handbook).not.toContain("—");
  });
});
