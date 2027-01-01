// Recruiting emails may not say what every agent makes, call the leads warm, or invent a shortage of spots.
//
// 2026-12-31: the email to old applicants said "$20,000+ produced by every agent last month" and "$10,000+ deposited
// by every agent last month". In December 20 agents wrote business, 2 of them reached $20,000, and nothing records
// what an agent deposited. Its admin preview is a separate copy, so the two are compared here as well.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");
const read = (f: string) => fs.readFileSync(path.join(root, f), "utf8");
const SENT = "supabase/functions/send-aged-lead-email/index.ts";
const PREVIEW = "src/components/dashboard/AgedLeadEmailPreview.tsx";

const CLAIMS: RegExp[] = [
  /\bby every agent\b/i,
  /\bevery agent (?:makes|made|earns|earned|produced|deposited)\b/i,
  /\bwarm[\s-]leads?\b/i,
  /\blimited number of (?:new )?agents\b/i,
  /\bour top producers started\b/i,
];
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const toText = (s: string) => stripComments(s).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const findClaims = (s: string) => CLAIMS.flatMap((p) => toText(s).match(p)?.[0] ?? []);

const functionsDir = "supabase/functions";
const files = [
  PREVIEW,
  "src/components/dashboard/QuickEmailMenu.tsx",
  "src/pages/UnlicensedOverview.tsx",
  `${functionsDir}/test-email-flows/index.ts`,
  ...fs.readdirSync(path.join(root, functionsDir))
    .filter((d) => /^send-/.test(d))
    .map((d) => `${functionsDir}/${d}/index.ts`)
    .filter((f) => fs.existsSync(path.join(root, f))),
];

describe("recruiting email claims", () => {
  it("no email or unlicensed page carries one", () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files.flatMap((f) => findClaims(read(f)).map((c) => `${f}: ${c}`))).toEqual([]);
  });

  it("the patterns catch every line they replaced", () => {
    for (const before of [
      "$20,000+</div><div>produced by every<br>agent last month",
      "$10,000+</div><div>deposited by every<br>agent last month",
      "Unlimited warm leads provided daily",
      "We're only accepting a limited number of new agents this month.",
      "most of our top producers started there",
    ]) expect(findClaims(before), before).not.toEqual([]);
  });

  it("the preview an admin approves says what the email says", () => {
    const sent = toText(read(SENT));
    const preview = toText(read(PREVIEW));
    for (const line of [
      "still interested in Galaxy?",
      "You applied to Galaxy Financial before. If you still want to sell life insurance, you can pick it back up any time.",
      "Here's what you get when you join:",
      "Complete training + mentorship included",
      "REAPPLY NOW",
    ]) {
      expect(sent, line).toContain(line);
      expect(preview, line).toContain(line);
    }
  });
});
