import { isDealId } from "@/lib/dealCelebrations";

/** Same on-screen time as deal and hire takeovers so people can film it. */
export const SHARE_CELEBRATION_DURATION_MS = 10_000;
/** A split saved together with a brand-new post already gets the deal takeover. */
export const SHARE_FRESH_POST_WINDOW_MS = 120_000;

export type SharedDeal = { dealId: string; writerId: string; partnerId: string };

/** Only a new deal_comp_splits row is a new shared deal. Updates are share-percentage edits. */
export function readRealtimeShare(payload: { eventType?: string; new?: unknown }): SharedDeal | null {
  if (payload.eventType !== "INSERT" || !payload.new || typeof payload.new !== "object") return null;
  const row = payload.new as Record<string, unknown>;
  if (!isDealId(row.deal_id) || !isDealId(row.posting_agent_id) || !isDealId(row.partner_agent_id)) return null;
  if (row.posting_agent_id === row.partner_agent_id) return null;
  return { dealId: row.deal_id, writerId: row.posting_agent_id, partnerId: row.partner_agent_id };
}

/** True when the deal itself was posted moments ago, so the deal celebration covers it. */
export function isFreshPost(postedAt: unknown, now: number): boolean {
  if (typeof postedAt !== "string") return false;
  const at = Date.parse(postedAt);
  return Number.isFinite(at) && now - at < SHARE_FRESH_POST_WINDOW_MS;
}

export function shareHeadline(share: SharedDeal, names: Record<string, string>): string {
  const writer = names[share.writerId];
  const partner = names[share.partnerId];
  if (writer && partner) return `${writer} + ${partner}`;
  return writer || partner ? `${writer || partner} shared a deal` : "Two agents shared a deal";
}
