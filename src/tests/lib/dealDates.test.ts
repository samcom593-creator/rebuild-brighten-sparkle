import { describe, expect, it } from "vitest";
import { birthDateHint, startDateHint } from "@/lib/dealDates";

describe("deal date hints", () => {
  it("flags a birth date typed as the start date, and a start a year out", () => {
    expect(startDateHint("1949-08-12", "2026-10-26")).toMatch(/before the sale/);
    expect(startDateHint("2027-11-09", "2026-11-09")).toMatch(/after the sale/);
  });
  it("stays quiet on normal or unfinished start dates", () => {
    for (const d of ["", "2026-12-28", "2027-02-03", "2026-11-01", "2027-06-26"]) expect(startDateHint(d, "2026-12-28")).toBeNull();
    expect(startDateHint("1949-08-12", "")).toBeNull();
  });
  it("flags impossible or unlikely birth dates only", () => {
    expect(birthDateHint("0183-09-12", "2026-12-28")).toMatch(/over 100/);
    expect(birthDateHint("0001-12-23", "2026-12-28")).toMatch(/over 100/);
    expect(birthDateHint("2026-04-23", "2026-12-28")).toMatch(/would be 0/);
    expect(birthDateHint("2027-04-23", "2026-12-28")).toMatch(/future/);
    expect(birthDateHint("2008-12-29", "2026-12-28")).toMatch(/would be 17/);
    for (const d of ["", "2008-12-28", "1949-08-12", "1926-12-28"]) expect(birthDateHint(d, "2026-12-28")).toBeNull();
  });
});
