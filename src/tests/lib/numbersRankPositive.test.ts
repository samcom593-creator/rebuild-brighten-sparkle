/**
 * Galaxy Daily Numbers (/numbers) and the rank badge on it (Sam, 2026-12-18): agents see a rank as a number only in the
 * top 10, a climb but never a drop, no "$0", and no earnings estimate built from an assumed 55% rate.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const numbers = readFileSync("src/pages/Numbers.tsx", "utf8");
const badge = readFileSync("src/components/dashboard/AgentRankBadge.tsx", "utf8");

describe("Numbers page and rank badge stay positive", () => {
  it("drops the hardcoded 0.55 earnings estimate", () => {
    expect(numbers).not.toMatch(/0\.55|est\./);
  });
  it("shows the weekly rank only in the top 10, and a dash instead of $0", () => {
    expect(numbers).toMatch(/weeklyStats\.rank > 0 && weeklyStats\.rank <= 10/);
    expect(numbers).toMatch(/weeklyStats\.alp > 0 \?/);
  });
  it("hides the badge below the top 10 and never draws a drop", () => {
    expect(badge).toMatch(/currentRank > 10\)/);
    expect(badge).not.toMatch(/TrendingDown|text-rose-400/);
    expect(badge).not.toMatch(/\(\$\{rankChange\} from yesterday\)/);
  });
});
