import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { insightChips, profileFacts, profileNotes, type LeadProfile } from "@/lib/galaxyDialer";

// Sam 12-11: "the more leads that they talk to ... the more profile being built on their lead card.
// This is existing info, objections, beneficiary, address, etc."
describe("lead profile built from every conversation", () => {
  const p: LeadProfile = {
    talks: 3,
    approval_status: "declined",
    bank_objection: true,
    mortgage_protection: false,
    existing_coverage: "  $10K through work  ",
    beneficiary: "daughter Maria",
    address: "4120 W Elm St",
    best_time: "after 5 PM",
    wants: "",
    health: null,
    pushback: ["I don't give my bank out on the phone", "", "x".repeat(90)],
    other_opportunities: ["final expense for mother"],
    notes: [
      { at: "2026-12-10T19:00:00Z", text: "Wants burial covered, daughter as beneficiary." },
      { at: "2026-12-08T19:00:00Z", text: "  " },
      { at: "2026-12-05T19:00:00Z", text: "Said call back after payday." },
      { at: null, text: "Older note." },
      { at: "2026-12-01T19:00:00Z", text: "Fourth note is not shown." },
    ],
  };

  it("lists only the facts somebody heard, in a fixed order, trimmed", () => {
    expect(profileFacts(p)).toEqual([
      { label: "Has now", value: "$10K through work" },
      { label: "Beneficiary", value: "daughter Maria" },
      { label: "Best time", value: "after 5 PM" },
      { label: "Address they gave", value: "4120 W Elm St" },
      { label: "Their pushback", value: "\"I don't give my bank out on the phone\"" },
    ]);
    expect(profileFacts(null)).toEqual([]);
    expect(profileFacts({ talks: 1 })).toEqual([]);
  });

  it("cuts a long fact instead of flooding the card", () => {
    const [f] = profileFacts({ health: "a".repeat(200) });
    expect(f.value).toHaveLength(140);
    expect(f.value.endsWith("…")).toBe(true);
  });

  it("shows the newest three summaries with the day, skipping blanks", () => {
    expect(profileNotes(p)).toEqual([
      { when: "Dec 10", text: "Wants burial covered, daughter as beneficiary." },
      { when: "Dec 5", text: "Said call back after payday." },
      { when: "", text: "Older note." },
    ]);
    expect(profileNotes(undefined)).toEqual([]);
  });

  it("chips read the combined profile the same way as one call", () => {
    expect(insightChips(p)).toEqual(["Carrier declined them before", "Pushed back on bank info", "final expense for mother"]);
    expect(insightChips({ approval_status: "not_said", spouse_coverage: true })).toEqual(["Wants spouse covered"]);
  });

  it("the card function keeps the own-live-call gate and returns the combined profile", () => {
    const sql = readFileSync(resolve(__dirname, "../../../supabase/migrations/20261212000500_dialer_lead_profile.sql"), "utf8");
    expect(sql).toMatch(/add column if not exists profile jsonb/);
    expect(sql).toMatch(/l\.user_id = \(select auth\.uid\(\)\) and l\.active/);
    expect(sql).toMatch(/s\.status in \('incall', 'dead', 'dispo'\)/);
    expect(sql).toMatch(/'insight', \(select to_jsonb\(known\) from known\)/);
    expect(sql).toMatch(/'profile', \(select case when p\.talks > 0 then to_jsonb\(p\) end from profile p\)/);
  });
});
