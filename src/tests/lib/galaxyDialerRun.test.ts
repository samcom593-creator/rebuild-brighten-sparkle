import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { breakStreak, emptyRun, nextCallGoal, phoenixDay, recordCall, runFlash, runTotals } from "@/lib/galaxyDialerRun";

const NOW = Date.parse("2026-12-19T18:00:00Z");

describe("galaxyDialerRun", () => {
  it("counts each call once, takes the newer outcome, and only goes up", () => {
    let run = emptyRun(phoenixDay(NOW));
    run = recordCall(run, "a", "N", 0, NOW);
    run = recordCall(run, "b", "NI", 75, NOW);
    run = recordCall(run, "c", "CALLBK", 40, NOW);
    run = recordCall(run, "c", "SALE", 30, NOW); // the same call tapped again
    expect(runTotals(run)).toEqual({ calls: 3, talks: 2, callbacks: 0, sold: 1, streak: 3, best: 3 });
    run = breakStreak(run);
    expect(runTotals(run)).toMatchObject({ calls: 3, streak: 0, best: 3 });
  });

  it("starts a new run on a new Phoenix day", () => {
    const old = recordCall(emptyRun("2026-12-18"), "a", "N", 0, NOW);
    expect(runTotals(old).calls).toBe(1);
    expect(old.day).toBe("2026-12-19");
  });

  it("flashes the biggest moment and sets the next goal", () => {
    const zero = runTotals(emptyRun("d"));
    expect(runFlash(zero, { ...zero, calls: 1, sold: 1, talks: 1 })).toMatch(/^Sold/);
    expect(runFlash(zero, { ...zero, calls: 1, callbacks: 1 })).toMatch(/Call-back booked/);
    expect(runFlash(zero, { ...zero, calls: 1, talks: 1 })).toMatch(/First real conversation/);
    expect(runFlash({ ...zero, calls: 9 }, { ...zero, calls: 10 })).toMatch(/^10 calls/);
    expect(runFlash({ ...zero, calls: 3 }, { ...zero, calls: 4 })).toBeNull();
    expect(nextCallGoal(0)).toMatchObject({ goal: 10, left: 10 });
    expect(nextCallGoal(10)).toMatchObject({ goal: 25, left: 15, from: 10 });
    expect(nextCallGoal(520)).toMatchObject({ goal: 600, left: 80 });
  });

  it("keeps lead age, grade and call counts off the agent's call screen", () => {
    const src = readFileSync(resolve(__dirname, "../../components/dialer/GalaxyCallScreen.tsx"), "utf8");
    expect(src).not.toMatch(/history\.head|history\.detail|first_seen_at|leadTypeLabel|lead_tier/);
  });
});
