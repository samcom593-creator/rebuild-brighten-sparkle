import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Every Help Center answer has to describe something the app really does (directive 3, 2026-12-18).
const help = readFileSync("src/pages/HelpCenter.tsx", "utf8");

describe("Help Center answers are true", () => {
  it("does not promise CE tracking the Producer Profile does not have", () => {
    expect(help).not.toMatch(/track it on your Producer Profile/i);
    expect(readFileSync("src/pages/ProducerProfile.tsx", "utf8")).not.toMatch(/continuing education/i);
  });

  it("carries no FAQ whose whole answer is that a feature does not exist", () => {
    expect(help).not.toMatch(/AI assistant|no in-app AI chat/i);
  });
});
