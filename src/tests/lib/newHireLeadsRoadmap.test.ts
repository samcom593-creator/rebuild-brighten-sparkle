import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

// 2026-12-19: starter leads go out once carrier contracting is recorded (leads_require_contract = true live),
// yet the roadmap told every new hire to "Open My Leads on Day 1" and My Leads said leads come when "Sam or
// Aisha" sends a bundle. A hire waiting on contracting landed on an empty page with a promise nobody keeps.
describe("new hire leads roadmap", () => {
  const stepper = source("src/components/dashboard/AgentOnboardingStepper.tsx");
  const myLeads = source("src/pages/MyLeads.tsx");
  const dialerStep = stepper.slice(stepper.indexOf('key: "dialer"'), stepper.indexOf('key: "first_deal"'));

  it("explains the order before contracting instead of linking to an empty My Leads page", () => {
    expect(dialerStep).toContain("Your starter leads land in My Leads as soon as your carrier contracting is recorded.");
    expect(dialerStep).toMatch(/action_label: dialer\?\.status === "complete" \|\| !carriersReady \? null : "Open My Leads"/);
    expect(dialerStep).toMatch(/action_url: dialer\?\.status === "complete" \|\| !carriersReady \? null : "\/dashboard\/my-leads"/);
    expect(dialerStep).toContain('carriersReady ? "available" : "locked"');
    expect(dialerStep).not.toContain("on Day 1");
  });

  it("keeps the dialer name on the brand constant", () => {
    expect(dialerStep).not.toContain("Galaxy Dialer");
    expect(dialerStep).toContain("${BRAND.shortName} Dialer");
  });

  it("tells an empty My Leads page what actually fills it", () => {
    expect(myLeads).toContain("New agents get a starter pack here once carrier contracting is recorded. Packs from your team land here too.");
    expect(myLeads).not.toContain("When Sam or Aisha gives you a bundle");
  });
});
