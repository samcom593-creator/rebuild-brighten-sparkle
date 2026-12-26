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

import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { GlassCard } from "@/components/ui/glass-card";
import { Skeleton } from "@/components/ui/skeleton";
import { ShieldAlert, ShieldCheck } from "lucide-react";
import { cn } from "@/lib/utils";

function fmtUsdCompact(n: number): string {
  if (!Number.isFinite(n) || n === 0) return "$0";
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
  agent_name: string | null;
  source: string | null;
}

const fmtDate = (iso: string | null | undefined) =>
  iso ? new Date(`${iso.slice(0, 10)}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "—";

/**
 * Each statement row says whose pay was taken: "paid_to:<name>". A policy's chargeback also takes back the upline's
 * override, and "debt_outstanding" rows are the owner's own balance. Neither is this agent's money.
 */
export const isAgentsOwnCharge = (r: { agent_name: string | null; status: string | null; source: string | null }) =>
  r.source !== "debt_outstanding" &&
  (!r.status?.startsWith("paid_to:") || r.status.slice("paid_to:".length).trim().toLowerCase() === (r.agent_name ?? "").trim().toLowerCase());

/** "paid_to:Samuel James" is how the import records a chargeback applied to a statement. */
const chargebackStatusLabel = (status: string | null) => {
  if (!status) return "status not on file";
  if (status.startsWith("paid_to:")) return `applied to ${status.slice("paid_to:".length).trim() || "a statement"}`;
  return status;
};

export function UpcomingChargebackCard({ agentId }: { agentId: string | null }) {
  const { data, isLoading, isError, refetch } = useQuery<CarrierChargebackRow[]>({
    queryKey: ["agent-carrier-chargebacks", agentId],
    enabled: !!agentId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("carrier_book_chargebacks" as any)
        .select("carrier, policy_number, amount, chargeback_on, status, reason, agent_name, source")
        .eq("agent_id", agentId!)
        .order("chargeback_on", { ascending: false })
        .limit(200);
      if (error) throw error;
      return ((data ?? []) as unknown as CarrierChargebackRow[]).filter(isAgentsOwnCharge);
    },
    staleTime: 5 * 60_000,
  });

  // A dead read makes `data` undefined, which an "empty means clean" branch would
  // render as a confident green card. That is a money lie: carrier chargebacks hit
  // commissions, and a dead feed is NOT a clean record. Gate on isError FIRST.
  if (isError) {
    return (
      <GlassCard className="p-4 border-l-2 border-rose-500/60">
        <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold flex items-center gap-1.5">
          <ShieldAlert className="h-3 w-3 text-rose-400" /> Carrier chargebacks
        </p>
        <h3 className="text-lg font-bold mt-1">Chargebacks didn't load</h3>
        <p className="text-sm text-muted-foreground mt-2">
          Your carrier chargebacks couldn't be read right now. This is a feed error — not a clean record. Don't read it as "no chargebacks."
          <button type="button" onClick={() => refetch()} className="underline underline-offset-2 ml-1 hover:text-foreground">
            Retry
          </button>
        </p>
      </GlassCard>
    );
  }

  const rows = data ?? [];
  const total = rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0);
  const outstanding = rows.filter((r) => (r.status ?? "").toLowerCase() === "outstanding");
  const carriers = Array.from(new Set(rows.map((r) => r.carrier).filter((c): c is string => Boolean(c))));
  const hasRows = rows.length > 0;

  return (
    <GlassCard className={cn(
      "p-4 border-l-2",
      isLoading ? "border-border" : !hasRows ? "border-emerald-500/60" : outstanding.length > 0 ? "border-rose-500/60" : "border-amber-500/60",
    )}>
      <div className="flex items-start justify-between mb-3">
        <div>
          <p className="text-[12px] uppercase tracking-widest text-muted-foreground font-semibold flex items-center gap-1.5">
            {!isLoading && !hasRows ? <ShieldCheck className="h-3 w-3 text-emerald-400" /> : <ShieldAlert className="h-3 w-3 text-rose-400" />}
            Carrier chargebacks
          </p>
          <h3 className="text-lg font-bold">
            {isLoading ? "Reading carrier statements…" : !hasRows ? "None on file" : `${rows.length} chargeback${rows.length === 1 ? "" : "s"} · ${fmtUsdCompact(total)}`}
          </h3>
        </div>
      </div>

      {isLoading ? (
        <div className="space-y-2"><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>
      ) : !hasRows ? (
        <p className="text-sm text-muted-foreground">
          No chargebacks have been taken from your pay in the carrier statements on file. This reads the imported statements, not a live carrier feed; a chargeback a carrier has not yet reported, or one filed under a different agent record, will not show here.
        </p>
      ) : (
        <dl className="grid grid-cols-2 gap-2 text-sm">
          <div>
            <dt className="text-[11px] uppercase text-muted-foreground">Taken from your pay</dt>
            <dd className="font-semibold tabular-nums">{fmtUsdCompact(total)}</dd>
          </div>
          <div>
            <dt className="text-[11px] uppercase text-muted-foreground">Carriers</dt>
            <dd className="font-semibold">{carriers.length ? carriers.join(", ") : "not on file"}</dd>
          </div>
          {outstanding.length > 0 && (
            <div className="col-span-2 rounded border border-rose-500/30 bg-rose-500/5 p-2">
              <dt className="text-[11px] uppercase text-rose-400">Outstanding</dt>
              <dd className="font-semibold tabular-nums text-rose-300">
                {outstanding.length} · {fmtUsdCompact(outstanding.reduce((s, r) => s + (Number(r.amount) || 0), 0))} · settle with the carrier or your manager
              </dd>
            </div>
          )}
          <div className="col-span-2">
            <dt className="text-[11px] uppercase text-muted-foreground">Most recent</dt>
            <dd className="text-sm text-muted-foreground tabular-nums">
              {fmtDate(rows[0]?.chargeback_on)}{rows[0]?.carrier ? ` · ${rows[0].carrier}` : ""}{rows[0]?.policy_number ? ` · #${rows[0].policy_number}` : ""} · {chargebackStatusLabel(rows[0]?.status ?? null)}
            </dd>
          </div>
        </dl>
      )}
    </GlassCard>
  );
}
