import { describe, expect, it } from "vitest";
import { carrierTone, leadCarrier, monthlyPremium, policyStanding } from "@/lib/leadCarrier";

describe("leadCarrier", () => {
  it("reads the carrier on file, then the POS source, and never a pack label", () => {
    expect(leadCarrier({ attrs: { policy_carrier: " Senior Life ", pos_source: "Americo" } })).toBe("Senior Life");
    expect(leadCarrier({ attrs: { pos_source: "Americo" } })).toBe("Americo");
    expect(leadCarrier({ attrs: { pos_source: "Policy info on file" } })).toBeNull();
    expect(leadCarrier({ attrs: { pos_source: "Readymode reported sale" } })).toBeNull();
    expect(leadCarrier({ attrs: null })).toBeNull();
  });

  it("gives every known carrier its own colour and any other carrier a steady one", () => {
    expect(carrierTone("Americo").stripe).not.toBe(carrierTone("Mutual of Omaha").stripe);
    expect(carrierTone("Some New Carrier")).toEqual(carrierTone("some new carrier"));
    expect(carrierTone(null).stripe).toBe("!border-l-transparent");
  });
});

describe("policyStanding", () => {
  it("puts the sheets' many spellings into plain words", () => {
    expect(policyStanding("Inforce")).toEqual({ label: "In force", good: true });
    expect(policyStanding("Active (Inforce)")).toEqual({ label: "In force", good: true });
    expect(policyStanding("Inforce (Extended Term)")).toEqual({ label: "In force, extended term", good: true });
    expect(policyStanding("Lapsed")).toEqual({ label: "Lapsed", good: false });
    expect(policyStanding("cancelled")).toEqual({ label: "Cancelled", good: false });
    expect(policyStanding("Pending")).toEqual({ label: "Pending", good: null });
  });

  it("says nothing when the sheet had no real status", () => {
    for (const v of ["No status", "unknown", "Policy Number", "", null, 3]) expect(policyStanding(v)).toBeNull();
  });
});

describe("monthlyPremium", () => {
  it("uses the monthly premium, else a twelfth of the annual one", () => {
    expect(monthlyPremium({ attrs: { policy_monthly_premium: 55 } })).toBe(55);
    expect(monthlyPremium({ attrs: { policy_annual_premium: 1200 } })).toBe(100);
    expect(monthlyPremium({ attrs: {} })).toBeNull();
  });
});
