/**
 * Recruit and client pipelines (Sam, 2026-12-18): the recruits waiting 48+ hours are the call to make today, not a red
 * "At Risk" tile, and an empty sold list points forward instead of saying "No sales yet".
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("pipeline copy stays forward-looking", () => {
  it("calls overdue recruits 'Reach out today' in amber, never 'At Risk' in red", () => {
    const src = readFileSync("src/pages/AgentPipeline.tsx", "utf8");
    expect(src).not.toMatch(/>\s*At Risk\s*</);
    expect(src).not.toMatch(/label="At Risk"|🔥 At Risk/);
    expect(src).toMatch(/label="Reach out today"/);
  });
  it("never tells an agent 'No sales yet'", () => {
    expect(readFileSync("src/pages/ClientPipeline.tsx", "utf8")).not.toMatch(/No sales yet/);
  });
});
