import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { businessDateKey, businessDayStartIso, isOnBusinessDay } from "@/lib/businessClock";
import { isWithinPolicyNumberGrace } from "@/lib/policyNumber";

const SRC = path.resolve(__dirname, "../..");
const UTC_TODAY = /new Date\(\)\s*\.toISOString\(\)\s*\.(slice\(\s*0\s*,\s*10|substring\(\s*0\s*,\s*10|split\(\s*["']T["'])/;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return e.name === "tests" ? [] : sources(p);
    return /\.tsx?$/.test(e.name) && !/\.test\./.test(e.name) ? [p] : [];
  });
}

describe("today is the Phoenix day", () => {
  afterEach(() => vi.useRealTimers());

  it("keeps an evening on the same day and starts the day at 07:00 UTC", () => {
    const evening = Date.parse("2026-12-29T02:00:00Z"); // 7 PM Dec 28 in Phoenix
    expect(businessDateKey(evening)).toBe("2026-12-28");
    expect(isOnBusinessDay("2026-12-29T02:00:00Z", "2026-12-28")).toBe(true);
    expect(isOnBusinessDay("2026-12-28T06:59:59Z", "2026-12-28")).toBe(false);
    expect(isOnBusinessDay("2026-12-28T15:00:00.123456+00:00", "2026-12-28")).toBe(true);
    expect(isOnBusinessDay(null, "2026-12-28")).toBe(false);
    expect(isOnBusinessDay("not a date", "2026-12-28")).toBe(false);
    expect(Date.parse(businessDayStartIso("2026-12-28"))).toBe(Date.parse("2026-12-28T07:00:00Z"));
  });

  it("allows a missing policy number through the evening of day 30, as the server does", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T02:00:00Z"));
    expect(isWithinPolicyNumberGrace("2026-11-28")).toBe(true);
    expect(isWithinPolicyNumberGrace("2026-11-27")).toBe(false);
  });

  it("never takes today from the UTC clock (a day ahead after 5 PM Phoenix)", () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(300);
    expect(UTC_TODAY.test("new Date().toISOString().slice(0, 10)")).toBe(true);
    expect(files.filter((f) => UTC_TODAY.test(readFileSync(f, "utf8"))).map((f) => path.relative(SRC, f))).toEqual([]);
  });
});
