import { describe, expect, it } from "vitest";
import { expandOptions, optionLabel, poolLeads } from "@/lib/galaxyDialer";

describe("smart pool lead options", () => {
  it("none ticked means every type and grade, never policyholders", () => {
    const all = expandOptions([]);
    expect(all).toHaveLength(16);
    expect(all).toContain("VETA");
    expect(all).not.toContain("POL");
  });
  it("a type means its four grades; a grade means only that grade; POL only when ticked", () => {
    expect(expandOptions(["VET"]).sort()).toEqual(["VETA", "VETB", "VETC", "VETD"]);
    expect(expandOptions(["VETB", "POL"]).sort()).toEqual(["POL", "VETB"]);
    expect(expandOptions(["XYZ", "VETZ"])).toEqual([]);
  });
  it("labels and counts", () => {
    expect(optionLabel("VETB")).toBe("Veterans B");
    expect(optionLabel("POL")).toBe("Policyholders");
    expect(poolLeads({ TX: { VETA: 10, POL: 3 }, OH: { VETA: 5 } }, ["TX", "OH"], ["VETA", "POL"])).toBe(18);
    expect(poolLeads(null, ["TX"], ["VETA"])).toBe(0);
  });
});
