import { describe, expect, it } from "vitest";
import { campaignLabel, expandOptions, optionLabel, parseCampaign, poolLeads } from "@/lib/galaxyDialer";

describe("smart pool lead options", () => {
  it("none ticked means every type and grade, never policyholders", () => {
    const all = expandOptions([]);
    expect(all).toHaveLength(20);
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
  it("mortgage leads are their own lead type (GXVAMTG)", () => {
    expect(parseCampaign("GXVAMTG")).toEqual({ state: "VA", type: "MTG" });
    expect(campaignLabel("GXVAMTG")).toBe("Virginia · Mortgage");
    expect(expandOptions(["MTG"]).sort()).toEqual(["MTGA", "MTGB", "MTGC", "MTGD"]);
  });
});
