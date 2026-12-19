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

  it("answers the social-sharing question with the screens that really share a win", () => {
    const entry = help.slice(help.indexOf("How do I share a Galaxy win on social?"));
    const answer = entry.slice(0, entry.indexOf("}] },") + 5);
    expect(answer).toContain('to: "/dashboard/awards"');
    expect(answer).toContain('to: "/dashboard/my-plaques"');
    expect(answer).not.toMatch(/Add a Deal/);
    expect(readFileSync("src/components/awards/SaveAwardMedia.tsx", "utf8")).toContain("Save to Photos");
    expect(readFileSync("src/pages/MyPlaques.tsx", "utf8")).toContain("/plaque/");
    const app = readFileSync("src/App.tsx", "utf8");
    expect(app).toContain('path="/dashboard/awards"');
    expect(app).toContain('path="/dashboard/my-plaques"');
  });

  it("links every destination instead of printing a raw path in the answer", () => {
    for (const m of help.matchAll(/\ba: "([^"]*)"/g)) expect(m[1], m[1].slice(0, 60)).not.toMatch(/\/dashboard\//);
  });
});
