import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// Sam 2026-12-18: the Home production board shows an agent gains only. Owner, manager and
// admin views keep comp assumptions, Advance lines, last-sale days and the carrier breakdown.
const src = readFileSync(resolve(__dirname, "../../components/dashboard/ScopedProductionScoreboard.tsx"), "utf8");
const lines = src.split("\n");

describe("production scoreboard, agent view", () => {
  it("derives the agent view from the effective role (so Sam's agent preview matches)", () => {
    expect(src).toContain('const agentView = useRolePreview().effectiveRole === "agent";');
  });

  it("gates every Advance sub-line behind the non-agent view", () => {
    const uses = lines.filter((line) => line.includes("advanceText(") && !line.includes("import "));
    expect(uses.length).toBeGreaterThanOrEqual(6);
    for (const line of uses) expect(line).toContain("!agentView");
  });

  it("gates the comp fallback percentage, the direct/override split and last-sale days", () => {
    const assumed = lines.findIndex((line) => line.includes("assumed {pct(data.comp.fallback_pct)}"));
    expect(lines.slice(assumed - 3, assumed).join("\n")).toContain("!agentView && unknownLevels > 0");
    expect(src).toContain("agentView ? null : <div><dt>Deals / overrides %</dt>");
    expect(src).toContain("!agentView && row.last_sale_date ? ` · last sale");
  });

  it("keeps the carrier placement and lapse breakdown off the agent board", () => {
    expect(src).toContain("{!agentView && <div className=\"border-t border-border p-4\"><CarrierPolicyCohortCard");
  });

  it("replaces zero headlines and the empty window with a forward-looking line", () => {
    expect(src).toContain('agentView ? "Your next deal posts here." : "Nothing posted in this window yet"');
    expect(src).toContain("!(agentView && data.personal.ap <= 0)");
    expect(src).toContain("agentView && (data.earnings.estimated_full ?? data.earnings.estimated) <= 0");
  });
});
