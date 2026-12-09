import { describe, expect, it } from "vitest";
import { carrierStatusWords } from "@/lib/carrierStatusWords";

describe("carrierStatusWords", () => {
  it("turns feed codes into words", () => {
    expect(carrierStatusWords("SUBMITTED_FOR_FUTURE_ISSUANCE")).toBe("Submitted for future issuance");
    expect(carrierStatusWords("NOT_TAKEN")).toBe("Not taken");
    expect(carrierStatusWords("FREE_LOOK")).toBe("Free look");
  });
  it("leaves written statuses and blanks alone", () => {
    expect(carrierStatusWords("Active - paid")).toBe("Active - paid");
    expect(carrierStatusWords(null)).toBe("");
  });
});
