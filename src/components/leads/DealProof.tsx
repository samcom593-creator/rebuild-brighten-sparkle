import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { QueryState } from "@/components/ui/query-state";
import { ShieldCheck } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { usd } from "@/lib/moneyBoard";
import { dayLabel } from "@/lib/carrierCoverage";

/**
 * Deal proof (Sam, 2026-12-09): "The goal is to make sure there's no fake deals. Agents putting deals in
 * because they want to look like they're selling ... Users are under different carriers that no one goes
 * and checks their own numbers."
 *
 * The carrier's own record is the only proof a posted deal is real. Short of that, a ten-minute call with
 * the client on our dialer is evidence. Everything else is a post nobody can check. owner_deal_proof()
 * (admin only) reads the carrier records tracker and the lead check; this card lists, per agent, how much
 * of what they posted is proven and every deal that is not. Read only.
 */

type RpcResult = PromiseLike<{ data: unknown; error: { message: string; code?: string } | null }>;
// MUST stay .bind(supabase): a bare `supabase.rpc as ...` detaches the method and every call throws.
const rpc = supabase.rpc.bind(supabase) as unknown as (fn: string, args?: Record<string, unknown>) => RpcResult;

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
  totals: { deals: number; on_record: number; talked: number; no_proof: number; waiting: number; no_proof_ap: number; posted_ap: number };
  agents: ProofAgent[];
  deals: ProofDeal[];
};

const WINDOW_DAYS = 30;
const n = (value: number) => value.toLocaleString();
const WHY: Record<string, string> = {
  not_listed: "the carrier does not list it",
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

export function DealProof() {
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery<ProofPayload | null>({
    queryKey: ["owner-deal-proof"],
    queryFn: async () => {
      const { data, error } = await rpc("owner_deal_proof", { p_days: WINDOW_DAYS });
      // Owner only. Anyone else on this page simply does not get the card.
      if (error) { if (error.code === "42501" || /not allowed/i.test(error.message)) return null; throw new Error(error.message); }
      return data as ProofPayload;
    },
    staleTime: 120_000,
  });
  if (q.isPending || (!q.isError && !q.data)) return null;

  const data = q.data;
  const flagged = (data?.agents ?? []).filter((a) => a.no_proof > 0 || a.talked > 0);
  return (
    <Card data-testid="deal-proof">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><ShieldCheck className="h-4 w-4 text-primary" /> Deal proof</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {q.isError || !data ? (
          <QueryState status="error" label="deal proof" error={q.error} onRetry={() => void q.refetch()} compact />
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              The carrier's own record is the only proof a posted deal is real. A ten-minute call with the client on our
              dialer is evidence. Last {data.days} days: {n(data.totals.on_record)} of {n(data.totals.deals)} posted deals are on a
              carrier's record{data.totals.waiting > 0 ? `, ${n(data.totals.waiting)} are too new to judge` : ""}.
            </p>
            {data.totals.no_proof > 0 ? (
              <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200" data-testid="no-proof-summary">
                {n(data.totals.no_proof)} posted deal{data.totals.no_proof === 1 ? "" : "s"} worth {usd(data.totals.no_proof_ap)} a year
                {data.totals.no_proof === 1 ? " has" : " have"} no proof: not on any carrier record and no real call on our dialer.
              </p>
            ) : (
              <p className="text-sm text-muted-foreground">Every posted deal has a carrier record or a real call behind it.</p>
            )}
            {flagged.map((a) => {
              const deals = data.deals.filter((d) => d.agent_id === a.agent_id);
              const isOpen = open === a.agent_id;
              return (
                <div key={a.agent_id} className="space-y-1.5 rounded-lg border border-border/50 px-3 py-2.5" data-testid="proof-row">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-sm font-medium">{a.name}</span>
                    <span className="text-sm tabular-nums">
                      {n(a.deals)} posted, {n(a.on_record)} on a carrier's record
                    </span>
                    {a.no_proof > 0 && (
                      <span className="text-sm font-semibold tabular-nums text-red-300">{n(a.no_proof)} with no proof ({usd(a.no_proof_ap)})</span>
                    )}
                    {a.talked > 0 && <span className="text-sm tabular-nums text-amber-300">{n(a.talked)} with a call only</span>}
                    {deals.length > 0 && (
                      <Button type="button" size="sm" variant="outline" className="ml-auto" aria-expanded={isOpen}
                        onClick={() => setOpen(isOpen ? null : a.agent_id)}>
                        {isOpen ? "Hide" : `Show the ${n(deals.length)}`}
                      </Button>
                    )}
                  </div>
                  {isOpen && (
                    <ul className="space-y-1 text-xs text-muted-foreground">
                      {deals.map((d) => (
                        <li key={d.deal_id} data-testid="proof-deal">
                          <span className="text-foreground">{dayLabel(d.posted_on)}, {d.client ?? "no client name"}</span>
                          {", "}{d.carrier ?? "no carrier"}{d.annual_premium != null ? `, ${usd(d.annual_premium)}` : ""}
                          {d.policy_number ? `, number ${d.policy_number}` : ""}: {whyLine(d)}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              );
            })}
          </>
        )}
      </CardContent>
    </Card>
  );
}
