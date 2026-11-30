import { describe, expect, it } from "vitest";
import { carrierPolicyNumberError, isWithinPolicyNumberGrace, normalizePolicyNumber, sanitizePolicyInput } from "@/lib/policyNumber";

describe("normalizePolicyNumber", () => {
  it("accepts the exact paste that lost a deal on 2026-08-28", () => {
    expect(normalizePolicyNumber("3002725\t")).toBe("3002725");
  });

  it("strips the invisibles a browser copy drags along", () => {
    expect(normalizePolicyNumber(" TA5055501079\u200b")).toBe("TA5055501079");
    expect(normalizePolicyNumber("\ufeffAMH6326916")).toBe("AMH6326916");
    expect(normalizePolicyNumber("\nPOL 123\r\n")).toBe("POL 123");
    expect(normalizePolicyNumber("\u00a0POL9\u00a0")).toBe("POL9");
  });

  it("still reduces a whitespace-only entry to nothing, so the server refuses it", () => {
    expect(normalizePolicyNumber("\t \n")).toBe("");
    expect(normalizePolicyNumber(null)).toBe("");
  });

  it("leaves an ordinary number untouched", () => {
    expect(normalizePolicyNumber("AB-12/34")).toBe("AB-12/34");
    expect(normalizePolicyNumber("0056759380")).toBe("0056759380");
  });

  it("does not trim while typing, so an internal space survives keystrokes", () => {
    expect(sanitizePolicyInput("POL 1")).toBe("POL 1");
    expect(sanitizePolicyInput("POL ")).toBe("POL ");
    expect(sanitizePolicyInput("POL\t")).toBe("POL ");
  });
});


describe("policy number grace period", () => {
  it("accepts sale day and day 30, but not day 31 or a future sale", () => {
    expect(isWithinPolicyNumberGrace("2026-10-12", "2026-10-12")).toBe(true);
    expect(isWithinPolicyNumberGrace("2026-09-12", "2026-10-12")).toBe(true);
    expect(isWithinPolicyNumberGrace("2026-09-11", "2026-10-12")).toBe(false);
    expect(isWithinPolicyNumberGrace("2026-10-13", "2026-10-12")).toBe(false);
  });
  it("rejects missing and impossible dates and handles year boundaries", () => {
    expect(isWithinPolicyNumberGrace("", "2026-10-12")).toBe(false);
    expect(isWithinPolicyNumberGrace("2026-02-30", "2026-03-01")).toBe(false);
    expect(isWithinPolicyNumberGrace("2025-12-20", "2026-01-01")).toBe(true);
  });
});


describe("carrier policy number entry", () => {
  it("accepts observed carrier number shapes and the explicit pending path", () => {
    for (const number of ["TA5643201947", "PTSN846270139", "56730291", ""]) {
      expect(carrierPolicyNumberError(number, "Ethos")).toBeNull();
    }
    expect(carrierPolicyNumberError("7GG 54218", "Combined")).toBeNull();
  });

  it("rejects cross-carrier entries, placeholders, and notes", () => {
    expect(carrierPolicyNumberError("TA5643201947", "Combined")).toMatch(/Combined/);
    expect(carrierPolicyNumberError("7GG54218", "Ethos")).toMatch(/Ethos/);
    expect(carrierPolicyNumberError("pending comp", "Ethos")).toMatch(/Ethos/);
    expect(carrierPolicyNumberError("00000000", "Ethos")).toMatch(/shown by the carrier/);
    expect(carrierPolicyNumberError("---", "Other")).toMatch(/shown by the carrier/);
  });
});
