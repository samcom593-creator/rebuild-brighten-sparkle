import { describe, expect, it } from "vitest";
import { agoLabel, typedPhone10 } from "@/lib/galaxyDialPad";
import { dialerCommandFields } from "@/lib/galaxyDialer";

describe("dial pad", () => {
  it("takes 10 digits in any format and drops a leading 1", () => {
    expect(typedPhone10("(602) 555-0142")).toBe("6025550142");
    expect(typedPhone10("+1 602.555.0142")).toBe("6025550142");
    expect(typedPhone10("602555014")).toBeNull();
    expect(typedPhone10("1025550142")).toBeNull(); // area codes never start with 0 or 1
    expect(typedPhone10("6021550142")).toBeNull(); // nor do exchanges
  });
  it("says how long ago in plain words", () => {
    const now = Date.parse("2026-12-10T18:00:00Z");
    expect(agoLabel("2026-12-10T17:59:40Z", now)).toBe("just now");
    expect(agoLabel("2026-12-10T17:48:00Z", now)).toBe("12 min ago");
    expect(agoLabel("2026-12-10T15:00:00Z", now)).toBe("3 h ago");
    expect(agoLabel("2026-12-09T12:00:00Z", now)).toBe("yesterday");
  });
  it("dials a typed number as a search, so a known lead dials as that lead", () => {
    const f = dialerCommandFields({ login: "a", pass: "b" }, { fn: "dial_number", phone: "+1 (602) 555-0142" });
    expect(f).toMatchObject({ function: "external_dial", value: "6025550142", phone_code: "1", search: "YES", preview: "NO" });
  });
});

describe("call log labels", () => {
  it("names each saved outcome and flags calls that were cut off", async () => {
    const { callResultLabel } = await import("@/lib/galaxyDialPad");
    expect(callResultLabel("SALE", 900)).toEqual({ text: "Sold · 15 min", tone: "win" });
    expect(callResultLabel("ERI", 400)).toEqual({ text: "Call cut off", tone: "cut" });
    expect(callResultLabel(null, null)).toEqual({ text: "No outcome saved", tone: "cut" });
    expect(callResultLabel("N", 20).text).toBe("No answer");
  });
});

describe("call back from a recording (Sam 12-11)", () => {
  it("hands the number to the dial pad through the link", async () => {
    const { callBackHref, handedNumber } = await import("@/lib/galaxyDialPad");
    expect(callBackHref("7153072245")).toBe("/dashboard/dialer?dial=7153072245");
    expect(handedNumber("?dial=7153072245")).toMatch(/715.*307.*2245/);
    expect(handedNumber("?dial=12")).toBe("");
    expect(handedNumber("")).toBe("");
  });
});
