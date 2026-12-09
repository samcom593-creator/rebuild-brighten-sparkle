import { describe, expect, it } from "vitest";
import { isFreshPost, readRealtimeShare, shareHeadline } from "@/lib/shareCelebrations";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const D = "33333333-3333-4333-8333-333333333333";

describe("share deal celebration (PL-BOB-ADD-SHARE-001)", () => {
  it("accepts a fresh split INSERT between two different agents", () => {
    expect(readRealtimeShare({ eventType: "INSERT", new: { deal_id: D, posting_agent_id: A, partner_agent_id: B } }))
      .toEqual({ dealId: D, writerId: A, partnerId: B });
  });
  it("ignores updates, deletes, malformed ids and self-splits", () => {
    expect(readRealtimeShare({ eventType: "UPDATE", new: { deal_id: D, posting_agent_id: A, partner_agent_id: B } })).toBeNull();
    expect(readRealtimeShare({ eventType: "DELETE", new: {} })).toBeNull();
    expect(readRealtimeShare({ eventType: "INSERT", new: { deal_id: "x", posting_agent_id: A, partner_agent_id: B } })).toBeNull();
    expect(readRealtimeShare({ eventType: "INSERT", new: { deal_id: D, posting_agent_id: A, partner_agent_id: A } })).toBeNull();
  });
  it("leaves a split saved with a brand-new post to the deal takeover", () => {
    const now = Date.parse("2026-12-08T03:00:00Z");
    expect(isFreshPost("2026-12-08T02:59:30Z", now)).toBe(true);
    expect(isFreshPost("2026-12-01T18:00:00Z", now)).toBe(false);
    expect(isFreshPost(null, now)).toBe(false);
  });
  it("names both agents, falling back safely", () => {
    const share = { dealId: D, writerId: A, partnerId: B };
    expect(shareHeadline(share, { [A]: "Myles", [B]: "Zach" })).toBe("Myles + Zach");
    expect(shareHeadline(share, { [B]: "Zach" })).toBe("Zach shared a deal");
    expect(shareHeadline(share, {})).toBe("Two agents shared a deal");
  });
});
