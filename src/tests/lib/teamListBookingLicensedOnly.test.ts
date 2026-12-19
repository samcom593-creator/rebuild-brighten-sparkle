import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

// builders-9: before the state exam people get written help only; the team call is for
// licensed people. Directive 2: no "at risk" wording on a screen agents see.
describe("My Team booking button follows the viewer's license", () => {
  const list = source("src/components/team/TeamList.tsx");

  it("offers the team call only when the viewer's own row is licensed", () => {
    expect(list).toContain('m.row.agent_id === myAgentId && m.row.license_status === "licensed"');
    expect(list).toMatch(/const teamBooking = viewerLicensed && bookingLink/);
  });

  it("an unlicensed viewer is pointed at written help, not a booking", () => {
    expect(list).toContain('"Questions about your next step? Our team is here to help."');
    expect(list).toContain('<Link to="/dashboard/help">Get team support');
  });

  it("keeps negative framing off the header", () => {
    expect(list).not.toMatch(/at risk/i);
  });
});
