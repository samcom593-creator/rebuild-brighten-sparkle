import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

// builders-6 / builders-2: the manager home carries no tile that is always empty and no
// link its viewer cannot open.
describe("manager home has no dead tiles or links", () => {
  const home = source("src/pages/ManagerCommandView.tsx");

  it("drops the staff-only upcoming calls read and its assistant copy", () => {
    expect(home).not.toContain('.from("v_upcoming_calls")');
    expect(home).not.toContain("Your assistant can add events");
  });

  it("links to the applicants page only for the roles its route admits", () => {
    expect(home).toContain("const canOpenApplicants = isAdmin || isManager;");
    const links = home.split('<Link to="/dashboard/recruiting">').length - 1;
    expect(links).toBe(2);
    for (const part of home.split('<Link to="/dashboard/recruiting">').slice(0, -1)) {
      expect(part.slice(-400)).toContain("canOpenApplicants ? (");
    }
  });
});
