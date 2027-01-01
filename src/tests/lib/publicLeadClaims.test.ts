// The booking page and llms.txt (what AI assistants read about Galaxy) may not promise daily or warm leads,
// equity, weekly pay, or how fast new agents license and sell.
//
// 2026-12-31: /schedule-call promised "Warm leads provided daily" and "Equity partnership". Of 117 agents who
// joined 7 to 90 days before, 31 were given leads in their first week, and nobody given leads in the last 30 days
// got them on more than 12 days. No equity program is on record. llms.txt also said "Most new agents are still at
// their day job when they write their first 5 policies", which no record supports.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");
const CLAIMS: RegExp[] = [
  /\bleads?\b[^.\n",]{0,20}\b(?:daily|every day)\b/i,
  /\bdaily\b[^.\n",]{0,15}\bleads?\b/i,
  /\bwarm[\s-]leads?\b|\bleads? are warm\b/i,
  /\bequity\b/i,
  /\bpaid weekly\b|\bweekly pay\b/i,
  /\bmost (?:new )?agents\b/i,
  /\d\s*[-–]\s*\d\s*weeks?\b/i,
];
const findClaims = (s: string) => CLAIMS.flatMap((p) => s.match(p)?.[0] ?? []);

describe("booking page and llms.txt claims", () => {
  it.each(["src/pages/ScheduleCall.tsx", "public/llms.txt"])("%s carries none", (file) => {
    const text = fs.readFileSync(path.join(root, file), "utf8");
    expect(text.length).toBeGreaterThan(1000);
    expect(findClaims(text)).toEqual([]);
  });

  it("the patterns catch every line they replaced", () => {
    for (const before of [
      "Warm leads provided daily",
      "Daily warm leads",
      "Equity partnership",
      "Commission range: 70%–145%, paid weekly.",
      "leads are warm (no upfront lead bill in the recruiting flow)",
      "Pre-licensing fast-track, 4–6 weeks part-time.",
      "Most new agents are still at their day job when they write their first 5 policies.",
    ]) expect(findClaims(before), before).not.toEqual([]);
  });
});
