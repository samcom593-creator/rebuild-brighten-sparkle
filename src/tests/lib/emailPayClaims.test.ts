// Emails to applicants may not promise pay, licensing speed, or who pays for licensing.
//
// 2026-12-31: the "Hired" email said "everything is paid for" while LICENSING_COST.whoPays is null and
// the covered-licensing offer is off until the licensing attorney's review is on file. Others promised
// "$10k+/month" and "$20,000 in their first month". check-landing-marketing-claims reads pages only.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = path.resolve(__dirname, "../../..");
const functionsDir = path.join(root, "supabase/functions");

const CLAIMS: RegExp[] = [
  /starting income of/i,
  /\$\s?[\d,.]+k?\+?\s*(?:\/|per |a |in )\s*month(?:ly)?\s+(?:income|opportunity|within)/i,
  /\$\s?[\d,.]+k?\+?\s+monthly income/i,
  /\b(?:our )?average agent\b[^.\n]{0,80}\$/i,
  /\bagents?\b[^.\n]{0,60}\b(?:making|earning)\s+\$\d/i,
  /\bnew agents wrote \$/i,
  /\d+x faster/i,
  /everything is paid for/i,
  /course is paid for/i,
  /licens\w+ costs? (?:is|are) (?:covered|paid)/i,
  /\bmost (?:of our )?(?:new )?agents\b[^.\n]{0,60}\b(?:finish|end up|close|get licensed)/i,
];

const stripComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
const findClaims = (raw: string) => {
  const text = stripComments(raw).replace(/<\/?(?:strong|b|em)\b[^>]*>/g, "");
  return CLAIMS.flatMap((p) => text.match(p)?.[0] ?? []);
};

const files = [
  ...fs.readdirSync(functionsDir, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && !/test/i.test(f))
    .map((f) => path.join("supabase/functions", f)),
  "src/components/dashboard/QuickEmailMenu.tsx",
];

describe("applicant emails make no pay, speed or who-pays promise", () => {
  it("no email source carries one", () => {
    expect(files.length).toBeGreaterThan(100);
    const hits = files.flatMap((f) => findClaims(fs.readFileSync(path.join(root, f), "utf8")).map((c) => `${f}: ${c}`));
    expect(hits).toEqual([]);
  });

  it("the patterns catch every sentence they replaced", () => {
    for (const before of [
      'and <strong style="color: #10b981;">everything is paid for</strong> — licensing costs',
      "the licensing cost is covered by Galaxy!",
      "Our average agent does <strong>$20,000 in production within their first month</strong>.",
      "Your $20K/Month Opportunity Awaits",
      "standing between you and a $10k+ monthly income is getting licensed.",
      "Starting income of $10k+/month",
      "Top-earning agents start making $5,000+/month within 60 days",
      "Agents who start in Week 1 get licensed <strong>3x faster</strong>.",
      "Most agents who haven't scheduled their exam by day 21 end up taking 2-3 months.",
      "Most agents finish by now",
      "most of our new agents finish their training course within the first few hours.",
      "Your pre-licensing course is paid for and sitting there.",
      "Two new agents wrote $5K in their first week last month",
    ]) expect(findClaims(before), before).not.toEqual([]);
  });
});
