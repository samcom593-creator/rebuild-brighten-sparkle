import { describe, expect, it } from "vitest";

import {
  LICENSING_LADDER_KEYS,
  RECENTLY_LICENSED_DAYS,
  RECENTLY_LICENSED_KEY,
  countLadder,
  parseStageParam,
  prelicensingHref,
  recentlyLicensedSince,
  shortName,
} from "@/lib/licensingProgress";

describe("licensingProgress", () => {
  it("counts each ladder step and reports 0 for an empty one", () => {
    const counts = countLadder([
      { license_progress: "finished_course" },
      { license_progress: "finished_course" },
      { license_progress: "passed_test" },
      { license_progress: "unlicensed" },
      { license_progress: "licensed" },
      { license_progress: null },
    ]);
    expect(counts.finished_course).toBe(2);
    expect(counts.passed_test).toBe(1);
    expect(counts.course_purchased).toBe(0);
    expect(Object.keys(counts).sort()).toEqual([...LICENSING_LADDER_KEYS].sort());
  });

  it("keeps the ladder in the order a recruit climbs it", () => {
    expect(LICENSING_LADDER_KEYS).toEqual([
      "course_purchased", "finished_course", "test_scheduled", "passed_test", "fingerprints_done", "waiting_on_license",
    ]);
  });

  it("opens the Pre-Licensing page on one stage", () => {
    expect(prelicensingHref("passed_test")).toBe("/dashboard/prelicensing?stage=passed_test");
    expect(prelicensingHref(RECENTLY_LICENSED_KEY)).toBe("/dashboard/prelicensing?stage=licensed_recent");
  });

  it("accepts only a stage the page knows", () => {
    const allowed = ["all", "passed_test", RECENTLY_LICENSED_KEY] as const;
    expect(parseStageParam("passed_test", allowed)).toBe("passed_test");
    expect(parseStageParam(RECENTLY_LICENSED_KEY, allowed)).toBe(RECENTLY_LICENSED_KEY);
    expect(parseStageParam("drop table", allowed)).toBeNull();
    expect(parseStageParam(null, allowed)).toBeNull();
    expect(parseStageParam("", allowed)).toBeNull();
  });

  it("puts the recently licensed window exactly 30 days back", () => {
    const now = new Date("2026-12-08T12:00:00.000Z");
    expect(RECENTLY_LICENSED_DAYS).toBe(30);
    expect(recentlyLicensedSince(now)).toBe("2026-11-08T12:00:00.000Z");
  });

  it("shortens a name without inventing one", () => {
    expect(shortName("Maria", "lopez")).toBe("Maria L.");
    expect(shortName("Maria", null)).toBe("Maria");
    expect(shortName(" ", "Lopez")).toBe("Lopez");
    expect(shortName(null, undefined)).toBe("No name");
  });
});
