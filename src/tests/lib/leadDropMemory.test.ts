/**
 * What Lead Manager remembers about each agent (2026-12-08).
 *
 * Sam: "make me have to do less typing, make it easier to remember ... different agents and their states, and
 * their preferred states." These are the rules that decide what is filled in for him: which packs can be sent
 * again exactly, who shows in the one-tap row, and how a pack is described.
 */
import { describe, expect, it } from "vitest";

import { describeDrop, parseDropRoster, parseRecipe, recentRecipients, sameStates, shortCount } from "@/lib/leadDropMemory";

const recipe = (over: Record<string, unknown> = {}, filters: Record<string, unknown> = {}) => ({
  pool: "dialer", limit: 200, at: "2026-12-08T22:48:58Z", filters: { sort: "tier", tiers: ["A"], states: ["KY", "SC", "IL"], ...filters }, ...over,
});

describe("remembered packs", () => {
  it("reads a pack the form can send again exactly", () => {
    expect(parseRecipe(recipe())).toEqual({
      pool: "dialer", limit: 200, at: "2026-12-08T22:48:58Z",
      filters: { tiers: ["A"], flags: [], states: ["KY", "SC", "IL"], campaigns: [], minAge: "", maxAge: "", vantageOnly: false, sort: "tier" },
    });
    expect(parseRecipe(recipe({ pool: "marketing" }, { require_flags: ["veteran"], min_age: 50, max_age: 80 }))?.filters)
      .toMatchObject({ flags: ["veteran"], minAge: "50", maxAge: "80" });
  });

  it("refuses a pack that holds anything the form cannot show, so the same again is never something else", () => {
    // a filter with no control on the form (set from a chat-run drop, or a work-history filter)
    expect(parseRecipe(recipe({}, { require: "client_data" }))).toBeNull();
    expect(parseRecipe(recipe({}, { caller: "Myles" }))).toBeNull();
    // a tier or a must-have the pool does not offer
    expect(parseRecipe(recipe({}, { tiers: ["S"] }))).toBeNull();
    expect(parseRecipe(recipe({}, { require_flags: ["veteran"] }))).toBeNull();
    // the policy-info POS controls only exist inside the POS queue
    expect(parseRecipe(recipe({ pool: "marketing" }, { tiers: [], require_flags: ["pos_departed_producer"] }))).toBeNull();
    expect(parseRecipe(recipe({ pool: "marketing" }, { tiers: [], sort: "departed" }))).toBeNull();
    expect(parseRecipe(recipe({ pool: "marketing" }, { tiers: [], sort: "departed", require_flags: ["pos_inventory", "pos_carrier:americo"] }))).not.toBeNull();
    expect(parseRecipe(recipe({ pool: "marketing" }, { tiers: [], sort: "premium" }))).toBeNull();
    expect(parseRecipe(recipe({ pool: "marketing" }, { tiers: [], sort: "premium", require_flags: ["pos_inventory", "pos_carrier:americo"] }))?.filters.sort).toBe("premium");
    // chargebacks are one marketing choice of their own, never mixed with the POS queue
    expect(parseRecipe(recipe({ pool: "marketing" }, { tiers: [], require_flags: ["chargeback"] }))?.filters.flags).toEqual(["chargeback"]);
    expect(parseRecipe(recipe({ pool: "dialer" }, { tiers: [], require_flags: ["chargeback"] }))).toBeNull();
    expect(parseRecipe(recipe({ pool: "marketing" }, { tiers: [], require_flags: ["chargeback", "pos_inventory"] }))).toBeNull();
    // malformed values
    expect(parseRecipe(recipe({ limit: 0 }))).toBeNull();
    expect(parseRecipe(recipe({ limit: 5001 }))).toBeNull();
    expect(parseRecipe(recipe({ pool: "everything" }))).toBeNull();
    expect(parseRecipe(recipe({ at: "not a date" }))).toBeNull();
    expect(parseRecipe(recipe({}, { states: ["KY", "ZZ"] }))).toBeNull();
    expect(parseRecipe(recipe({}, { min_age: "50" }))).toBeNull();
    expect(parseRecipe(recipe({}, { vantage_only: true }))).toBeNull();
    expect(parseRecipe(null)).toBeNull();
  });

  it("describes a pack in the words on the form", () => {
    const filters = { tiers: [], flags: [], states: [], campaigns: [], minAge: "", maxAge: "", vantageOnly: false, sort: "tier" };
    expect(describeDrop("dialer", "Dialer", { ...filters, tiers: ["A"], states: ["KY", "SC", "IL"] })).toBe("Dialer · Tier A · KY, SC, IL");
    expect(describeDrop("dialer", "Dialer", { ...filters, tiers: ["A", "pos"] })).toBe("Dialer · A, POS");
    expect(describeDrop("dialer", "Dialer", { ...filters, tiers: ["F"] })).toBe("Dialer · Fresh");
    expect(describeDrop("marketing", "Marketing", { ...filters, flags: ["veteran"], states: ["HI"] })).toBe("Marketing · Veteran · HI");
    expect(describeDrop("marketing", "Marketing", { ...filters, flags: ["pos_inventory", "pos_carrier:mutual_of_omaha", "pos_age:under_9mo"], sort: "departed" }))
      .toBe("Marketing · POS · mutual of omaha · policy under 9 months · departed agents first");
    expect(describeDrop("marketing", "Marketing", { ...filters, flags: ["chargeback"] })).toBe("Marketing · Chargebacks");
    expect(describeDrop("marketing", "Marketing", { ...filters, flags: ["pos_inventory", "pos_carrier:americo"], sort: "premium" }))
      .toBe("Marketing · POS · americo · highest premium first");
    expect(describeDrop("winback", "Win-back", { ...filters, tiers: ["A"], vantageOnly: true, minAge: "50" })).toBe("Win-back · Lapsed · Vantage only · age 50 and up");
    expect(describeDrop("marketing", "Marketing", { ...filters, minAge: "40", maxAge: "75" })).toBe("Marketing · age 40 to 75");
    expect(describeDrop("marketing", "Marketing", filters)).toBe("Marketing");
  });
});

describe("the roster's memory", () => {
  const rows = [
    { user_id: "u-myles", licensed: ["HI", "IL", "KY", "LA", "OH", "SC"], states: ["KY", "SC", "IL", "HI"], usual: ["KY", "SC", "IL"], saved: false,
      unworked: 1027, live_leads: 1175, drops: 7, last_drop_at: "2026-12-09T01:02:24Z", recipes: [recipe(), recipe({}, { require: "client_data" })] },
    { user_id: "u-danon", licensed: [], states: ["ca", " tx ", "WI", "ZZ", "CA"], usual: ["FL"], saved: true, unworked: -3, live_leads: "68",
      drops: 16, last_drop_at: "2026-12-08T18:25:22Z", recipes: "none" },
    { user_id: "u-new", licensed: ["AZ"], states: ["AZ"], usual: ["AZ"], saved: false, unworked: 0, live_leads: 0, drops: 0, last_drop_at: null, recipes: [] },
    { licensed: ["TX"] },
    "junk",
  ];

  it("reads each agent, cleans the states and drops what it cannot read", () => {
    const memory = parseDropRoster(rows);
    expect([...memory.keys()]).toEqual(["u-myles", "u-danon", "u-new"]);
    expect(memory.get("u-myles")).toMatchObject({ usual: ["KY", "SC", "IL"], unworked: 1027, live_leads: 1175, saved: false });
    expect(memory.get("u-myles")!.recipes).toHaveLength(1);
    // lower case and spaces are cleaned, unknown codes and repeats are dropped, a usual state is always one of their states
    expect(memory.get("u-danon")).toMatchObject({ states: ["CA", "TX", "WI", "FL"], usual: ["FL"], saved: true, unworked: 0, live_leads: 0, recipes: [] });
    expect(parseDropRoster(null).size).toBe(0);
    expect(parseDropRoster({ user_id: "x" }).size).toBe(0);
  });

  it("lists the people dropped to most recently first, and nobody who was never dropped to", () => {
    const memory = parseDropRoster(rows);
    const agents = [{ user_id: "u-new" }, { user_id: "u-danon" }, { user_id: "u-gone" }, { user_id: "u-myles" }];
    expect(recentRecipients(agents, memory).map((agent) => agent.user_id)).toEqual(["u-myles", "u-danon"]);
    expect(recentRecipients(agents, memory, 1).map((agent) => agent.user_id)).toEqual(["u-myles"]);
  });

  it("compares state selections without caring about order", () => {
    expect(sameStates(["KY", "SC"], new Set(["SC", "KY"]))).toBe(true);
    expect(sameStates(["KY"], ["KY", "SC"])).toBe(false);
    expect(sameStates([], [])).toBe(true);
  });

  it("shortens a lead count to fit a chip", () => {
    expect([0, 999, 1000, 1204, 9999, 10_000, 45_300].map(shortCount)).toEqual(["0", "999", "1K", "1.2K", "9.9K", "10K", "45K"]);
  });
});
