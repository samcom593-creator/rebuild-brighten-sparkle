import { describe, expect, it } from "vitest";
import {
  agentLine, dayLabel, dealReasonLine, dealsForAgent, mergedLine, parseCarrierCoverage, sourceLine, trendLine,
  type CoverageDeal,
} from "@/lib/carrierCoverage";
import { coveragePayload } from "@/tests/lib/carrierCoverage.fixture";

const usd = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

describe("carrier coverage", () => {
  it("parses the owner list and keeps every count", () => {
    const data = parseCarrierCoverage(coveragePayload());
    expect(data.totals).toEqual({ posted: 226, onFile: 57, otherCode: 45, missing: 89, missingAp: 140328.84, noFeed: 35, agentsMissing: 14, agentsEmptyTab: 4 });
    expect(data.agents[1]).toMatchObject({ name: "Mia Example", tabEmpty: true, topReason: "no_writing_code" });
    expect(data.deals[0].carrierNumber).toBe("TA1094185552");
    expect(dealsForAgent(data.deals, "a2")).toHaveLength(1);
    expect(data.countedTwice.rows[0].extraAp).toBe(1925);
  });

  it("refuses a malformed result instead of printing zeros", () => {
    expect(() => parseCarrierCoverage(null)).toThrow();
    expect(() => parseCarrierCoverage(coveragePayload({ totals: { posted: "many" } }))).toThrow();
    expect(() => parseCarrierCoverage(coveragePayload({ deals: [{ ...coveragePayload().deals[0], reason: "vibes" }] }))).toThrow();
    expect(() => parseCarrierCoverage(coveragePayload({ agents: [{ ...coveragePayload().agents[0], missing: -1 }] }))).toThrow();
  });

  it("explains each reason in a sentence", () => {
    const deal = (over: Partial<CoverageDeal>): CoverageDeal => ({ ...parseCarrierCoverage(coveragePayload()).deals[0], ...over });
    expect(dealReasonLine(deal({}))).toBe("Carrier has this sale under Mike Example's code as TA1094185552.");
    expect(dealReasonLine(deal({ reason: "number_mistyped" }))).toBe("Policy number looks mistyped. Carrier has TA1094185552.");
    expect(dealReasonLine(deal({ reason: "same_sale_other_post", otherPoster: "Mike Example" }))).toBe("Same sale as Mike Example's post. Carrier has TA1094185552.");
    expect(dealReasonLine(deal({ reason: "too_new", carrierNumber: null }))).toContain("last 2 days");
    expect(dealReasonLine(deal({ reason: "no_writing_code" }))).toBe("No writing code in the Ethos or Combined downline.");
  });

  it("summarizes an agent and flags a stale carrier read", () => {
    const data = parseCarrierCoverage(coveragePayload());
    expect(agentLine(data.agents[0], usd)).toBe("21 not found · $30,033 a year · 36 filed under Mike Example, Sam Example");
    expect(sourceLine(data.sources[0])).toEqual({ text: "Combined last read 15 days ago", stale: true });
    expect(sourceLine(data.sources[1])).toEqual({ text: "Ethos read 12 minutes ago", stale: false });
    expect(sourceLine({ carrier: "Ethos", lastOkAt: "2026-12-09T01:27:27Z", hoursStale: -0.4 }).text).toBe("Ethos read 1 minute ago");
    expect(sourceLine({ carrier: "Ethos", lastOkAt: null, hoursStale: null })).toEqual({ text: "Ethos has never been read", stale: true });
  });

  it("prints a posted date as the calendar day it names, whatever the viewer's time zone", () => {
    expect(dayLabel("2026-12-08")).toBe("Dec 8");
    expect(dayLabel("2026-01-01")).toBe("Jan 1");
    expect(dayLabel(null)).toBe("never");
    expect(dayLabel("not a date")).toBe("not a date");
  });

  it("reports the daily change only once there are two days", () => {
    const data = parseCarrierCoverage(coveragePayload());
    expect(trendLine(data.trend)).toBe("Down 3 since 2026-12-07 (92 to 89).");
    expect(trendLine(data.trend.slice(1))).toBeNull();
  });

  it("reports the client-details merges and tolerates a payload from before Ayro was retired", () => {
    const data = parseCarrierCoverage(coveragePayload());
    expect(mergedLine(data.merged)).toBe("14 deals matched to the carrier on client details. 9 policy numbers corrected; 5 left as typed.");
    expect(mergedLine({ linked: 0, numbers: 1, blocked: 0 })).toBe("1 deal matched to the carrier on client details. 1 policy number corrected.");
    expect(mergedLine({ linked: 0, numbers: 0, blocked: 0 })).toBeNull();
    const old = parseCarrierCoverage(coveragePayload({
      merged: undefined, ayro_last_read: "2026-09-25T03:33:11Z",
      deals: [{ ...coveragePayload().deals[0], reason: "other_book" }],
    }));
    expect(old.merged).toBeNull();
    expect(old.deals[0].reason).toBe("no_writing_code");
  });
});
