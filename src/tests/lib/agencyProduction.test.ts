import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const calls = vi.hoisted(() => ({ log: [] as unknown[][], pages: [] as unknown[] }));
vi.mock("@/integrations/supabase/client", () => {
  const query: Record<string, unknown> = {};
  for (const name of ["select", "gte", "lte", "order", "range", "abortSignal"]) {
    query[name] = (...args: unknown[]) => { calls.log.push([name, ...args]); return query; };
  }
  query.then = (done: (value: unknown) => void) => done(calls.pages.shift());
  return { supabase: { from: (table: string) => { calls.log.push(["from", table]); return query; } } };
});

import { dailyTotals, loadAgencyDeals, lowProducers, mixBy, mondayOf, priorRange, productType, sumPremium, weekOverWeek, UNATTRIBUTED_AGENT_ID, type AgencyDeal } from "@/lib/agencyProduction";

const deal = (over: Partial<AgencyDeal>): AgencyDeal => ({
  row_key: "k", agent_id: "a", agent_name: "Agent A", annual_premium: 1000, carrier: "Ethos", product: "Term", posted_date: "2026-12-28", ...over,
});

beforeEach(() => { calls.log = []; calls.pages = []; });

describe("agency production", () => {
  it("reads the live view for the whole range, page after page", async () => {
    calls.pages = [
      { data: Array.from({ length: 500 }, (_, i) => deal({ row_key: `p1-${i}` })), error: null },
      { data: [deal({ row_key: "p2" })], error: null },
    ];
    expect(await loadAgencyDeals("2026-12-01", "2026-12-28")).toHaveLength(501);
    expect(calls.log).toContainEqual(["from", "v_production_unified"]);
    expect(calls.log).toContainEqual(["gte", "posted_date", "2026-12-01"]);
    expect(calls.log).toContainEqual(["lte", "posted_date", "2026-12-28"]);
  });

  it("fails loudly instead of returning an empty list", async () => {
    calls.pages = [{ data: null, error: new Error("down") }];
    await expect(loadAgencyDeals("2026-12-01", "2026-12-28")).rejects.toThrow("down");
  });

  it("splits 14 days into two equal weeks", () => {
    const wow = weekOverWeek([
      deal({ posted_date: "2026-12-28" }), deal({ posted_date: "2026-12-22", annual_premium: 500 }),
      deal({ posted_date: "2026-12-21", annual_premium: 700 }), deal({ posted_date: "2026-12-15", annual_premium: 50 }),
      deal({ posted_date: "2026-12-14", annual_premium: 9999 }), deal({ posted_date: "2055-04-02", annual_premium: 9999 }),
    ], "2026-12-28");
    expect([wow.thisWeekTotal, wow.lastWeekTotal]).toEqual([1500, 750]);
    expect(wow.deltaPct).toBe(100);
    expect(wow.chart.map(d => d.weekday)).toEqual(["Tue", "Wed", "Thu", "Fri", "Sat", "Sun", "Mon"]);
  });

  it("tells low sellers apart from a week with no sales", () => {
    expect(lowProducers([])).toEqual({ list: [], producers: 0 });
    const low = lowProducers([
      deal({ agent_id: "a", annual_premium: 3000 }), deal({ agent_id: "a", annual_premium: 2000 }),
      deal({ agent_id: "b", agent_name: "Agent B", annual_premium: 900 }), deal({ agent_id: null, annual_premium: 10 }),
    ]);
    expect(low.producers).toBe(2);
    expect(low.list).toEqual([{ agentId: "b", name: "Agent B", deals: 1, ap: 900 }]);
  });

  it("never ranks the no-agent bucket as a person, but keeps its premium in the agency total", () => {
    const deals = [deal({ agent_id: UNATTRIBUTED_AGENT_ID, agent_name: "Vantage Financial (API aggregate)", annual_premium: 900 }), deal({ annual_premium: 800 })];
    expect(lowProducers(deals)).toEqual({ list: [{ agentId: "a", name: "Agent A", deals: 1, ap: 800 }], producers: 1 });
    expect(sumPremium(deals)).toBe(1700);
  });

  it("counts a person's two records as one seller", () => {
    const deals = [deal({ agent_id: "main", annual_premium: 3305 }), deal({ agent_id: "second", annual_premium: 1941 })];
    expect(lowProducers(deals).list).toHaveLength(2);
    expect(lowProducers(deals, new Map([["second", "main"]]))).toEqual({ list: [], producers: 1 });
  });

  it("groups by name and keeps missing names visible", () => {
    const mix = mixBy([deal({ carrier: "Aflac", annual_premium: 100 }), deal({}), deal({ carrier: " " })], "carrier");
    expect(mix.map(r => [r.name, r.ap, r.deals])).toEqual([["Ethos", 1000, 1], ["Not recorded", 1000, 1], ["Aflac", 100, 1]]);
    expect(sumPremium([deal({}), deal({ annual_premium: null })])).toBe(1000);
  });

  it("reads typed products and carrier codes as one policy type", () => {
    for (const name of ["Whole", "whole", "Whole life", "tawln", "gawln", "banwlsi", "Trustage Guaranteed Acceptance Whole Life"]) expect(productType(name)).toBe("Whole life");
    expect(["Final Expense- Level Sub Name: 45-80", "term", "IUL"].map(productType)).toEqual(["Final expense", "Term", "Universal life"]);
    for (const name of ["Life", "Under 75 - Standard", "Banner Life", "", null]) expect(productType(name)).toBe("Type not entered");
    expect(mixBy([deal({ product: "whole" }), deal({ product: "tawln" })], "product")).toEqual([{ name: "Whole life", ap: 2000, deals: 2 }]);
  });

  it("walks calendar days across a year end", () => {
    expect(dailyTotals([deal({ posted_date: "2027-01-01" })], "2026-12-30", "2027-01-02").map(d => [d.day, d.deals]))
      .toEqual([["2026-12-30", 0], ["2026-12-31", 0], ["2027-01-01", 1], ["2027-01-02", 0]]);
    expect(dailyTotals([], "2026-01-01", "2026-12-31")).toHaveLength(90);
    expect(priorRange("2026-12-01", "2026-12-28")).toEqual({ from: "2026-11-03", to: "2026-11-30" });
    expect(priorRange("2026-12-28", "2026-12-28")).toEqual({ from: "2026-12-27", to: "2026-12-27" });
    expect([mondayOf("2026-12-28"), mondayOf("2027-01-03"), mondayOf("2026-12-27")]).toEqual(["2026-12-28", "2026-12-28", "2026-12-21"]);
  });

  it("the Command Center never reads the stopped import again", () => {
    const page = readFileSync(path.resolve(__dirname, "../../pages/AgentCommandDashboard.tsx"), "utf8");
    expect(page).not.toMatch(/from\(\s*["']agentlink_deals_snapshot/);
  });
});
