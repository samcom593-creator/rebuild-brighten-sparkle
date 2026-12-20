/**
 * Rank bands on the agent dashboard (src/lib/agentRankBand.ts).
 *
 * Pinned (Sam, 2026-12-18): no rank above #3 renders as a number on an agent screen,
 * a rank with $0 behind it is never shown, and the dashboard imports these helpers
 * rather than formatting ranks on its own.
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import { agencyChipLabel, rankBand, rankCellLabel, teamTileHint, teamTileValue } from "@/lib/agentRankBand";

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;

describe("rankBand", () => {
  it("shows the exact rank only for the top three with production", () => {
    expect(rankBand(1, 2500)).toEqual({ kind: "rank", rank: 1 });
    expect(rankBand(3, 1)).toEqual({ kind: "rank", rank: 3 });
    expect(rankBand(4, 2500)).toEqual({ kind: "top10" });
    expect(rankBand(10, 2500)).toEqual({ kind: "top10" });
    expect(rankBand(11, 2500)).toEqual({ kind: "board" });
    expect(rankBand(87, 2500)).toEqual({ kind: "board" });
  });

  it("never shows a rank that has no production behind it", () => {
    expect(rankBand(1, 0)).toEqual({ kind: "none" });
    expect(rankBand(42, null)).toEqual({ kind: "none" });
    expect(rankBand(null, 2500)).toEqual({ kind: "none" });
    expect(rankBand(0, 2500)).toEqual({ kind: "none" });
  });

  it("copy never carries a number above #3", () => {
    for (let rank = 1; rank <= 120; rank++) {
      const band = rankBand(rank, 1000);
      for (const text of [rankCellLabel(band), agencyChipLabel(band, 1000, usd), teamTileValue(band), teamTileHint(band)]) {
        const digits = text.match(/#(\d+)/);
        if (digits) expect(Number(digits[1])).toBeLessThanOrEqual(3);
      }
    }
    expect(rankCellLabel(rankBand(7, 500))).toBe("Top 10");
    expect(rankCellLabel(rankBand(50, 500))).toBe("On the board");
    expect(rankCellLabel(rankBand(50, 0))).toBe("—");
    expect(agencyChipLabel(rankBand(2, 900), 900, usd)).toBe("#2 in the agency this month");
    expect(agencyChipLabel(rankBand(30, 900), 900, usd)).toBe("$900 posted this month");
    expect(agencyChipLabel(rankBand(30, 0), 0, usd)).toBe("Your first deal this month puts you on the board");
    expect(teamTileValue(rankBand(12, 900))).toBe("Top 3 within reach");
  });

  it("the agent dashboard renders ranks only through these helpers", () => {
    const src = readFileSync(resolve(process.cwd(), "src/pages/AgentCommandDashboard.tsx"), "utf8");
    expect(src).toMatch(/from "@\/lib\/agentRankBand"/);
    // No raw `#${...rank...}` template anywhere on the agent dashboard.
    expect(src).not.toMatch(/`#\$\{[^}]*rank[^}]*\}/i);
    // The decline chip and the "Behind" pace label are gone from the agent board: positive-only for agents.
    expect(src).not.toContain("money-chip--down");
    expect(src).not.toMatch(/"Behind"/);
    expect(src).not.toContain("Chargebacks · lapses");
    // Sam 2026-12-18: no negative verdicts or gaps about the agent on their own Home.
    expect(src).not.toContain("activity_state.replaceAll");
    expect(src).not.toContain(`" to match"`);
    expect(src).not.toContain("Last production day");
    expect(src).not.toContain("No production logged");
    expect(src).not.toContain('title="No deals yet"');
    expect(src).not.toMatch(/Close rate <b>/);
  });
});
