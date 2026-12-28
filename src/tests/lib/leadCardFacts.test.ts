import { describe, expect, it } from "vitest";
import { cleanPackName, leadFactChips, leadHistoryNote, leadTypeChips, HIDDEN_DETAIL_KEYS } from "@/lib/leadCardFacts";

describe("lead card facts (agents never see grade, pool or lead age)", () => {
  it("strips pool and date from a pack name and keeps the rest", () => {
    expect(cleanPackName("Jontay Taylor - Dec 16 (marketing)")).toBe("Jontay Taylor");
    expect(cleanPackName("Edwin Ac-lumor - Nov 10 (dialer)")).toBe("Edwin Ac-lumor");
    expect(cleanPackName("AZ Final Expense | Dec 15 | Jontay Taylor")).toBe("AZ Final Expense | Jontay Taylor");
    expect(cleanPackName("Morning leads · Samuel · Nov 26")).toBe("Morning leads · Samuel");
    expect(cleanPackName("Pack 2026-12-01 (winback)")).toBe("Pack");
    expect(cleanPackName("Dec 16 (marketing)")).toBe("Your leads");
    expect(cleanPackName(null)).toBe("Your leads");
  });

  it("turns the grader's reason into call history and drops the grade and list name", () => {
    expect(leadHistoryNote("Talked to an agent, never bought · Veterans-D")).toBe("Talked to an agent before and did not buy.");
    expect(leadHistoryNote("Never reached, dialed 3 times or fewer · Fex")).toBe("Never answered before.");
    expect(leadHistoryNote("Royal Neighbors · Simplified Issue WL Ages 50-75 · Lapsed")).toBe("Lapsed policy: Royal Neighbors, Simplified Issue WL Ages 50-75.");
    expect(leadHistoryNote("supplier-reported policy owner")).toBe("Reported to own a policy already.");
    // A reason that is only a grade or a list says nothing about the client.
    expect(leadHistoryNote("Fresh: loaded in the dialer, never called · General-A")).toBeNull();
    expect(leadHistoryNote("veteran")).toBeNull();
    expect(leadHistoryNote(null)).toBeNull();
    for (const r of ["Talked to an agent, never bought · Veterans-D", "Never reached, dialed 3 times or fewer · Fex"]) {
      expect(leadHistoryNote(r)).not.toMatch(/Veterans-D|Fex|General-A|\b[A-D]\b/);
    }
  });

  it("names only veteran, beneficiary, final expense and mortgage as the lead type", () => {
    expect(leadTypeChips({ quality_reason: "Talked to an agent · Veterans-D" }).map((c) => c.label)).toEqual(["Veteran"]);
    expect(leadTypeChips({ bundle_name: "AZ Final Expense | Jontay" }).map((c) => c.label)).toEqual(["Final expense"]);
    expect(leadTypeChips({ quality_reason: "Beneficiary-B" }).map((c) => c.label)).toEqual(["Beneficiary lead"]);
    expect(leadTypeChips({ attrs: { pool: "marketing" }, quality_reason: "General-A" })).toEqual([]);
  });

  it("never turns a source or age flag into a chip", () => {
    const labels = leadFactChips({ attrs: { veteran: true, vantage: true, readymode_number: true, under_9mo: true, ssn_collected: true } })
      .map((c) => c.label);
    expect(labels).toEqual(["Veteran", "SSN given before"]);
  });

  it("hides list, source and worked-date fields from the client file", () => {
    for (const k of ["lead_type", "source_file", "dialer_campaign", "call_date", "times_dialed"]) expect(HIDDEN_DETAIL_KEYS.has(k)).toBe(true);
    expect(HIDDEN_DETAIL_KEYS.has("beneficiary")).toBe(false);
  });
});
