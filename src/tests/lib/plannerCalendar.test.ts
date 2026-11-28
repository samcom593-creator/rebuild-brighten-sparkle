import { describe, expect, it } from "vitest";
import { plannerGoogleCalendarUrl, plannerICS } from "@/lib/plannerCalendar";

const block = {
  id: "example", title: "Schedule, June", category: "admin", notes: "First\nSecond",
  block_date: "2026-06-15", start_hour: 9, end_hour: 24,
};

describe("planner export", () => {
  it("uses the chosen IANA zone and handles midnight on the next day", () => {
    const central = new URL(plannerGoogleCalendarUrl(block, "America/Chicago"));
    const phoenix = new URL(plannerGoogleCalendarUrl(block, "America/Phoenix"));
    expect(central.searchParams.get("ctz")).toBe("America/Chicago");
    expect(central.searchParams.get("dates")).toBe("20260615T140000Z/20260616T050000Z");
    expect(phoenix.searchParams.get("dates")).toBe("20260615T160000Z/20260616T070000Z");
    const ics = plannerICS([block], "America/Chicago");
    expect(ics).toContain("DTSTART:20260615T140000Z");
    expect(ics).toContain("DTEND:20260616T050000Z");
    expect(ics).toContain("SUMMARY:Schedule\\, June");
    expect(ics).toContain("DESCRIPTION:First\\nSecond");
  });
});
