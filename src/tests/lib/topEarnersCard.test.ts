import { describe, expect, it } from "vitest";
import {
  clampPosition, movePosition, parsePosterPrefs, pickPodium, podiumAlt, podiumDates, podiumFilename, podiumInitials,
} from "@/lib/topEarnersCard";

const earner = (id: string, gross: number, extra: Partial<{ name: string | null; is_owner: boolean; deals: number; full_gross: number }> = {}) =>
  ({ id, name: `Agent ${id}`, is_owner: false, deals: 1, gross, ...extra });

describe("top earners podium", () => {
  it("ranks by money made, keeps the owner and anyone at $0 off, and takes three", () => {
    const podium = pickPodium([
      earner("a", 500), earner("owner", 99_000, { is_owner: true }), earner("b", 4_200.4, { deals: 3 }),
      earner("c", 0), earner("d", 900), earner("e", 1_500, { name: "  " }),
    ]);
    expect(podium.map((e) => e.id)).toEqual(["b", "e", "d"]);
    expect(podium[0]).toEqual({ id: "b", name: "Agent b", amount: 4_200.4, deals: 3 });
    expect(podium[1].name).toBe("—");
  });

  it("breaks a tie by name so the order never flips between loads", () => {
    expect(pickPodium([earner("z", 100, { name: "Zed" }), earner("y", 100, { name: "Amy" })]).map((e) => e.name)).toEqual(["Amy", "Zed"]);
  });

  it("writes the dates the way the poster prints them", () => {
    expect(podiumDates("2026-12-08", "2026-12-08")).toBe("Dec 8, 2026");
    expect(podiumDates("2026-12-01", "2026-12-08")).toBe("Dec 1–8, 2026");
    expect(podiumDates("2026-01-01", "2026-12-08")).toBe("Jan 1 – Dec 8, 2026");
    expect(podiumDates("2026-12-28", "2027-01-03")).toBe("Dec 28, 2026 – Jan 3, 2027");
  });

  it("names the file and the initials", () => {
    expect(podiumFilename("month", "2026-12-08")).toBe("galaxy-top-earners-month-2026-12-08.png");
    expect(podiumInitials("Jontay Taylor")).toBe("JT");
    expect(podiumInitials("Edwin Ac-lumor Jr")).toBe("EJ");
    expect(podiumInitials("—")).toBe("GF");
  });

  it("leaves every dollar figure out of the description when amounts are off", () => {
    const spec = { range: "week" as const, start: "2026-12-07", end: "2026-12-08", earners: pickPodium([earner("a", 1234), earner("b", 800)]), showAmounts: true };
    expect(podiumAlt(spec)).toBe("Top earners this week, Dec 7–8, 2026. 1st: Agent a, $1,234. 2nd: Agent b, $800.");
    expect(podiumAlt({ ...spec, showAmounts: false })).not.toMatch(/\$/);
  });
});

describe("where the card sits", () => {
  it("stays between the first poster and just past the last", () => {
    expect(clampPosition(-3, 4)).toBe(0);
    expect(clampPosition(9, 4)).toBe(4);
    expect(clampPosition(Number.NaN, 4)).toBe(0);
    expect(movePosition(0, -1, 4)).toBe(0);
    expect(movePosition(2, 1, 4)).toBe(3);
    // A saved spot past a shorter wall moves from where the card is shown, not from the stale number.
    expect(movePosition(9, -1, 4)).toBe(3);
  });

  it("reads saved choices one field at a time and ignores anything broken", () => {
    expect(parsePosterPrefs(null)).toEqual({ position: 0, range: "month", showAmounts: true });
    expect(parsePosterPrefs("{not json")).toEqual({ position: 0, range: "month", showAmounts: true });
    expect(parsePosterPrefs(JSON.stringify({ position: 2.9, range: "year", showAmounts: false }))).toEqual({ position: 2, range: "year", showAmounts: false });
    expect(parsePosterPrefs(JSON.stringify({ position: -1, range: "decade", showAmounts: "no" }))).toEqual({ position: 0, range: "month", showAmounts: true });
  });
});

describe("top earners podium: full first year", () => {
  it("prints and ranks by the full first year, with the advance kept for the small line", () => {
    // b is paid less up front (a longer advance) but makes more in the year: the year decides the order.
    const podium = pickPodium([earner("a", 600, { full_gross: 1_200 }), earner("b", 500, { full_gross: 1_500 })]);
    expect(podium.map((e) => [e.id, e.amount, e.advance])).toEqual([["b", 1_500, 500], ["a", 1_200, 600]]);
    expect(podiumAlt({ range: "month", start: "2026-12-01", end: "2026-12-09", earners: podium, showAmounts: true }))
      .toContain("1st: Agent b, $1,500 (advance $500)");
  });
  it("falls back to the advance alone when the server sent no full year", () => {
    expect(pickPodium([earner("a", 600)])[0]).toEqual({ id: "a", name: "Agent a", amount: 600, deals: 1 });
  });
});
