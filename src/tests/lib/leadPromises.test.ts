// Job pages and applicant emails may not promise exclusive or unlimited leads, "no cold calling", or paid licensing.
//
// 2026-12-31: /careers and every /careers/<state> page said "exclusive web + dialer leads, no cold calling" and
// "we sponsor licensing" (also in the job data Google reads). In the 90 days before, 7,678 of 24,193 numbers handed
// to agents went to two or more of them, and LICENSING_COST.whoPays is null.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");
const CLAIMS: RegExp[] = [
  /\bexclusive\b[^.\n"]{0,30}\bleads?\b/i,
  /\bunlimited\b[^.\n"]{0,30}\bleads?\b/i,
  /\b(?:no|without|never|zero)\s+cold[\s-]?call/i,
  /\bsponsor(?:s|ed|ing)?\s+(?:your\s+)?licens/i,
  /\blicens\w*\s+sponsor/i,
  /\bget licensed\b[^.\n"]{0,10}\bsponsor/i,
];
const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const findClaims = (raw: string) => CLAIMS.flatMap((p) => stripComments(raw).match(p)?.[0] ?? []);

const functionsDir = "supabase/functions";
// PR #631 takes "unlimited warm leads" out of these two; drop this list once it is on main.
const IN_PR_631 = ["send-bulk-unlicensed-outreach", "send-outreach-email"];
const files = [
  "src/pages/CareersIndex.tsx",
  "src/pages/StateCareerLanding.tsx",
  "src/components/dashboard/AgedLeadEmailPreview.tsx",
  ...fs.readdirSync(path.join(root, functionsDir))
    .filter((d) => /^send-/.test(d) && !IN_PR_631.includes(d))
    .map((d) => path.join(functionsDir, d, "index.ts"))
    .filter((f) => fs.existsSync(path.join(root, f))),
];

describe("lead and licensing promises", () => {
  it("no job page or applicant email carries one", () => {
    expect(files.length).toBeGreaterThan(30);
    expect(files.flatMap((f) => findClaims(fs.readFileSync(path.join(root, f), "utf8")).map((c) => `${f}: ${c}`))).toEqual([]);
  });

  it("the patterns catch every sentence they replaced", () => {
    for (const before of [
      "Lead supply: exclusive web + dialer leads",
      "A-rated carriers, lead supply, no cold-calling.",
      "uncapped commissions with no cold calling required.",
      "Unlimited warm leads provided daily",
      "Free Sales Academy training (licensing sponsorship available)",
      "we sponsor licensing through the Galaxy Sales Academy",
      "(or willingness to get licensed — we sponsor)",
    ]) expect(findClaims(before), before).not.toEqual([]);
  });
});
