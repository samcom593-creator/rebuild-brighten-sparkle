// The checks a typed number or email passes before it goes on a lead (Sam, 2026-12-29). The database function
// my_lead_update_contact applies the same phone rules; these keep the card from offering Save on a number the
// server would refuse.
import { describe, expect, it } from "vitest";
import { cleanEmail, cleanUsPhone, peopleSearchLinks, phoneProblem } from "@/lib/leadContact";
import { formatPhoneDisplay } from "@/lib/phone";

describe("cleanUsPhone", () => {
  it("keeps ten real digits and drops a leading 1", () => {
    expect(cleanUsPhone("(615) 234-5678")).toBe("6152345678");
    expect(cleanUsPhone("+1 615 234 5678")).toBe("6152345678");
    expect(cleanUsPhone("1-615-234-5678")).toBe("6152345678");
  });
  it("refuses numbers no client line can have", () => {
    for (const bad of ["", "123", "615234567", "1152345678", "0152345678", "9112345678", "6159112345",
      "6155551234", "2222222222", "06152345678", "616234567890"]) {
      expect(cleanUsPhone(bad), bad).toBeNull();
    }
  });
});

describe("phoneProblem", () => {
  it("stays quiet while the number is still being typed", () => {
    expect(phoneProblem("")).toBeNull();
    expect(phoneProblem("615")).toBeNull();
    expect(phoneProblem("(615) 234-567")).toBeNull();
    expect(phoneProblem("(615) 234-5678")).toBeNull();
  });
  it("names the problem once ten digits are in", () => {
    expect(phoneProblem("(615) 555-1234")).toMatch(/not a working US number/);
    expect(phoneProblem("616234567890")).toMatch(/more than 10 digits/);
  });
});

describe("cleanEmail and the shared phone display", () => {
  it("lowercases a real email and refuses a broken one", () => {
    expect(cleanEmail(" Jane.Doe@Example.COM ")).toBe("jane.doe@example.com");
    expect(cleanEmail("foo@bar")).toBeNull();
    expect(cleanEmail("a..b@x.com")).toBeNull();
    expect(cleanEmail("no spaces@x.com")).toBeNull();
  });
  it("formats ten digits for the Save button", () => {
    expect(formatPhoneDisplay("6152345678")).toBe("(615) 234-5678");
  });
});

describe("peopleSearchLinks", () => {
  it("fills in the client's name and where they live", () => {
    const [tps, fps] = peopleSearchLinks({ first: "Mary Ann", last: "O'Neil", city: "Nashville", state: "tn" });
    expect(tps.label).toBe("TruePeopleSearch");
    const url = new URL(tps.href);
    expect(url.origin + url.pathname).toBe("https://www.truepeoplesearch.com/results");
    expect(url.searchParams.get("name")).toBe("Mary Ann O'Neil");
    expect(url.searchParams.get("citystatezip")).toBe("Nashville, TN");
    expect(fps.href).toBe("https://www.fastpeoplesearch.com/name/mary-ann-o-neil_nashville-tn");
  });
  it("uses the state alone when no city is on file, and offers nothing without a name", () => {
    const [tps, fps] = peopleSearchLinks({ first: "Bo", last: "Lee", state: "GA" });
    expect(new URL(tps.href).searchParams.get("citystatezip")).toBe("GA");
    expect(fps.href).toBe("https://www.fastpeoplesearch.com/name/bo-lee_ga");
    expect(peopleSearchLinks({ first: " ", last: null, state: "GA" })).toEqual([]);
  });
});
