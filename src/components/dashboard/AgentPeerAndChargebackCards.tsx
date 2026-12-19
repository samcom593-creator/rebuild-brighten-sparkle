// UpcomingChargebackCard — the agent's CARRIER chargebacks from
// carrier_book_chargebacks (imported carrier statements; RLS lets an agent read
// their own rows and their downline's). MP-PROJ-INP-TRUTH (2026-11-25) moved it
// here from v_agent_charge_rollup, which (a) was Stripe lead/card CHARGES billed
// to the agent, not chargebacks, and (b) is gated WHERE is_owner(), so for every
// non-owner it returned zero rows and the card printed "Clean — no flags" while
// 10 agents carried 57 chargebacks / $15,699 in the carrier table, five of them
// at Foresters' FINAL collection stage. A card that could only ever be green was
// the 465-row fake-success disease on a money surface.
//
// RegionPeerCard used to live here. It asked v_agent_command_center for other
// agents by license_states, a column that view never had, and since 2026-11-09
// the view returns an agent only their own row. Every licensed agent saw a red
// "feed error" in its place, so it was removed on 2026-12-03. The leaderboard
// is the place an agent sees where they stand.

import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { GlassCard } from "@/components/ui/glass-card";
import { Skeleton } from "@/components/ui/skeleton";
import { LifeBuoy, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";

function fmtUsdCompact(n: number): string {
  if (Math.abs(n) >= 1_000_000) return `$${(n / 1_000_000).toFixed(2)}M`;
  if (Math.abs(n) >= 10_000)    return `$${(n / 1_000).toFixed(1)}k`;
  return `$${Math.round(n).toLocaleString()}`;
}

interface CarrierChargebackRow {
  carrier: string | null;
  policy_number: string | null;
  amount: number | string | null;
  chargeback_on: string | null;
  status: string | null;
  reason: string | null;
}

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null;

// Sam 2026-12-18: on an agent's Home this is a service list ("Policies to save") with one action,
// not a rose loss tally. The owner keeps the full chargeback view on BookOfBusiness / ChargebackWatch.
export function UpcomingChargebackCard({ agentId }: { agentId: string | null }) {
  const { data, isLoading, isError, refetch } = useQuery<CarrierChargebackRow[]>({
    queryKey: ["agent-carrier-chargebacks", agentId],
    enabled: !!agentId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("carrier_book_chargebacks" as any)
        .select("carrier, policy_number, amount, chargeback_on, status, reason")
        .eq("agent_id", agentId!)
        .order("chargeback_on", { ascending: false })
        .limit(200);
      if (error) throw error;
      return (data ?? []) as unknown as CarrierChargebackRow[];
    },
    staleTime: 5 * 60_000,
  });

  // A dead read makes `data` undefined, which an "empty means clean" branch would
  // render as a confident all-clear. A failed read is never shown as a clean book.
  if (isError) {
    return (
      <GlassCard className="p-4 border-l-2 border-border">
        <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold flex items-center gap-1.5">
          <LifeBuoy className="h-3 w-3 text-primary" aria-hidden="true" /> Policies to save
        </p>
        <p className="text-sm text-muted-foreground mt-2">
          Your carrier statements did not load, so this list is not confirmed yet.
          <button type="button" onClick={() => refetch()} className="underline underline-offset-2 ml-1 hover:text-foreground">
            Retry
          </button>
        </p>
      </GlassCard>
    );
  }

  const rows = data ?? [];
  const outstanding = rows.filter((r) => (r.status ?? "").toLowerCase() === "outstanding");
  const owed = outstanding.reduce((s, r) => s + (Number(r.amount) || 0), 0);
  const hasRows = rows.length > 0;
  const latest = rows[0];
  const latestDate = fmtDate(latest?.chargeback_on);

  return (
    <GlassCard className={cn("p-4 border-l-2", isLoading ? "border-border" : !hasRows ? "border-emerald-500/60" : "border-primary/60")}>
      <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold flex items-center gap-1.5">
        {!isLoading && !hasRows ? <ShieldCheck className="h-3 w-3 text-emerald-500" aria-hidden="true" /> : <LifeBuoy className="h-3 w-3 text-primary" aria-hidden="true" />}
        Policies to save
      </p>
      <h3 className="text-lg font-bold">
        {isLoading ? "Reading carrier statements…" : !hasRows ? "All clear" : `${rows.length} ${rows.length === 1 ? "policy" : "policies"} to save`}
      </h3>

      {isLoading ? (
        <div className="space-y-2 mt-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>
      ) : !hasRows ? (
        <p className="text-sm text-muted-foreground mt-1">No chargebacks in the carrier statements on file.</p>
      ) : (
        <div className="mt-2 space-y-2 text-sm">
          <p className="text-muted-foreground">
            A call to the client can bring coverage back and keep the policy paying.
            {latest?.carrier || latest?.policy_number ? <> Start with {latest?.carrier ?? "the carrier"}{latest?.policy_number ? ` #${latest.policy_number}` : ""}{latestDate ? ` (${latestDate})` : ""}.</> : null}
          </p>
          {outstanding.length > 0 && owed > 0 && (
            <p className="rounded border border-amber-500/30 bg-amber-500/5 p-2 text-foreground">
              {outstanding.length} open with the carrier · {fmtUsdCompact(owed)} · settle with the carrier or your manager
            </p>
          )}
          <Link to="/dashboard/agent-pipeline" className="inline-flex font-semibold text-primary underline underline-offset-2">Work my clients</Link>
        </div>
      )}
    </GlassCard>
  );
}
