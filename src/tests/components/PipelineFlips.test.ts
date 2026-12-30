import { describe, expect, it } from "vitest";
import { sellingMatches, stateFromSearch, type SellingAgent } from "@/components/clients/PipelineSharing";
import { flipBonusLabel, flipStatusLabel } from "@/components/clients/MyFlips";

const roster: SellingAgent[] = [
  { agent_id: "1", name: "Jontay Taylor", agent_code: "JT", states: ["AZ"] },
  { agent_id: "2", name: "Myles Benavides", agent_code: "MB", states: ["CA", "OH"] },
  { agent_id: "3", name: "Aisha Kebbeh", agent_code: "AK", states: [] },
  { agent_id: "4", name: "Calvin Reed", agent_code: "CR", states: null },
];

describe("who has the client's state", () => {
  it("reads a state code or a full state name", () => {
    expect(stateFromSearch("ca")).toBe("CA");
    expect(stateFromSearch(" California ")).toBe("CA");
    expect(stateFromSearch("new york")).toBe("NY");
    expect(stateFromSearch("Cal")).toBeNull();
    expect(stateFromSearch("Jontay")).toBeNull();
  });
  it("lists only the agents who hold that state", () => {
    expect(sellingMatches(roster, "California").map(a => a.name)).toEqual(["Myles Benavides"]);
    expect(sellingMatches(roster, "AZ").map(a => a.name)).toEqual(["Jontay Taylor"]);
    expect(sellingMatches(roster, "TX")).toEqual([]);
  });
  it("still finds agents by name", () => {
    expect(sellingMatches(roster, "Calv").map(a => a.name)).toEqual(["Calvin Reed"]);
  });
});

describe("flip bonus labels", () => {
  it("says what the referrer is owed", () => {
    expect(flipBonusLabel({ bonus_usd: "100.00", bonus_state: "owed" })).toBe("$100 owed");
    expect(flipBonusLabel({ bonus_usd: 100, bonus_state: "paid" })).toBe("$100 paid");
    expect(flipBonusLabel({ bonus_usd: 100, bonus_state: "waiting" })).toBe("$100 once issued and paid");
    expect(flipBonusLabel({ bonus_usd: 100, bonus_state: "none" })).toBe("No bonus");
    expect(flipStatusLabel("issued_paid")).toBe("In force with the carrier");
    expect(flipStatusLabel("something new")).toBe("Status unclear");
  });
});
