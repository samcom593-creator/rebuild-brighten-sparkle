/**
 * Deal proof: wording and parsing for owner_deal_proof() (see src/components/leads/DealProof.tsx).
 * The carrier's own record is proof. A ten-minute call on our dialer is evidence. Anything else is a
 * post nobody can check.
 */
export type ProofAgent = {
  agent_id: string; name: string; deals: number; on_record: number; talked: number; no_proof: number;
  waiting: number; no_proof_ap: number; posted_ap: number;
};
export type ProofDeal = {
  deal_id: string; agent_id: string; client: string | null; carrier: string | null; policy_number: string | null;
  posted_on: string; annual_premium: number | null; proof: "none" | "call"; why: string | null;
  lead_origin: "pack" | "ours" | "outside" | "unknown"; talk_seconds: number;
};
export type ProofPayload = {
  days: number;
  unmatched_dialer_sales?: { seat: string; calls: number }[];
  totals: { deals: number; on_record: number; talked: number; no_proof: number; waiting: number; no_proof_ap: number; posted_ap: number };
  agents: ProofAgent[];
  deals: ProofDeal[];
};

const WHY: Record<string, string> = {
  not_listed: "the carrier does not list it",
  undisclosed_writer: "the carrier shows a different writing code from the one disclosed; review the deal",
  no_writing_code: "no writing code of theirs on file, and no other code lists it",
  no_feed: "a carrier we cannot read",
  no_policy_number: "no valid policy number",
  same_sale_other_post: "another agent posted the same sale",
};

/** "the carrier does not list it, and the client is not one of our leads" */
export function whyLine(deal: Pick<ProofDeal, "proof" | "why" | "lead_origin" | "talk_seconds">): string {
  const why = WHY[deal.why ?? ""] ?? "not on a carrier record";
  const lead = deal.lead_origin === "outside" ? "the client is not one of our leads"
    : deal.lead_origin === "unknown" ? "no phone or name to match" : "the client is one of our leads";
  const talk = deal.proof === "call" ? `talked ${Math.round(deal.talk_seconds / 60)} minutes on our dialer` : "no real call on our dialer";
  return `${why}; ${lead}; ${talk}`;
}


/** A reply in any other shape is a failed read, never an empty (clean) board. */
export function parseDealProof(raw: unknown): ProofPayload {
  const p = raw as Partial<ProofPayload> | null;
  if (!p || typeof p !== "object" || !p.totals || typeof p.totals.deals !== "number" || !Array.isArray(p.agents) || !Array.isArray(p.deals)) {
    throw new Error("the deal proof reply was not in the expected shape");
  }
  return p as ProofPayload;
}
