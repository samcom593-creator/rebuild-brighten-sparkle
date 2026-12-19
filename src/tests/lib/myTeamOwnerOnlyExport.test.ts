import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

// builders-8: crm_agents_export answers the owner only, so nobody else is offered the button.
describe("My Team agents CSV is offered to the owner only", () => {
  const crm = source("src/pages/DashboardCRM.tsx");
  it("wraps the download item in the owner check", () => {
    const at = crm.indexOf("Download agents CSV");
    expect(at).toBeGreaterThan(-1);
    const before = crm.slice(Math.max(0, at - 400), at);
    expect(before).toContain("{isAdmin ? (");
    expect(before).toContain("downloadAgentsCsv");
  });
});
