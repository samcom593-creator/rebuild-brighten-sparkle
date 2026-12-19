import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

// builders-11: a leader is also an agent, so "let go" and "fired" counts are the owner's
// words only. The leader reads "former teammates" and no churn count.
describe("leader screens carry no let-go or fired counts", () => {
  const bringBack = source("src/components/team/BringBackList.tsx");
  const callSheet = source("src/pages/EthosCallSheet.tsx");

  it("Bring back keeps the owner's wording behind the owner check", () => {
    expect(bringBack).toContain("const ownerWords = isAdmin;");
    expect(bringBack).toContain('{ownerWords && letGo > 0 ? ` ${letGo} ${letGo === 1 ? "person you let go stays"');
    expect(bringBack).toContain("{ownerWords && query.data && rosterCount !== undefined ? (");
    expect(bringBack).toContain('{ownerWords ? <>Show people I let go');
    expect(bringBack).toContain(': "Show former teammates"}');
    expect(bringBack).toContain('!ownerWords && group.key === "let_go" ? "Former teammates" : group.label');
    expect(bringBack).toContain('p.standing === "let_go" ? "Former teammate"');
  });

  it("the call sheet's fired / no-production footer is shown only to the full-sheet owner view", () => {
    const at = callSheet.indexOf("fired or not interested");
    expect(at).toBeGreaterThan(-1);
    expect(callSheet.slice(Math.max(0, at - 300), at)).toContain("{seesAll && sheet.data.hidden");
  });
});
