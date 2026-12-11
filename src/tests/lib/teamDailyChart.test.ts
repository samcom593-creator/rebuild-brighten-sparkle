import { describe, expect, it } from "vitest";
import { teamChartPoints, teamChartWindow } from "@/lib/teamDailyChart";

describe("team daily chart", () => {
  it("widens a short period to the 14 days ending with it", () => {
    expect(teamChartWindow("2026-12-08", "2026-12-09")).toEqual({ start: "2026-11-25", end: "2026-12-09" });
    expect(teamChartWindow("2026-12-01", "2026-12-09")).toEqual({ start: "2026-12-01", end: "2026-12-09" });
  });

  it("fills empty days with zero and keeps every dollar", () => {
    const rows = [{ day: "2026-12-02", ap: 1200.5, deals: 2 }, { day: "2026-12-05", ap: 800, deals: 1 }];
    const points = teamChartPoints(rows, { start: "2026-12-01", end: "2026-12-09" });
    expect(points).toHaveLength(8);
    expect(points.reduce((s, p) => s + p.bar, 0)).toBeCloseTo(2000.5, 2);
    expect(points[1]).toMatchObject({ key: "2026-12-02", bar: 1200.5, note: "2 deals" });
  });

  it("switches to Monday weeks past two months, still adding up", () => {
    const rows = Array.from({ length: 90 }, (_, i) => ({ day: new Date(Date.UTC(2026, 8, 1 + i)).toISOString().slice(0, 10), ap: 100, deals: 1 }));
    const points = teamChartPoints(rows, { start: "2026-09-01", end: "2026-11-30" });
    expect(points.length).toBeLessThan(15);
    expect(points.reduce((s, p) => s + p.bar, 0)).toBe(9000);
    expect(points[1].label).toMatch(/^Week of /);
  });
});
