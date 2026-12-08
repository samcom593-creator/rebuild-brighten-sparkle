import type { ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Flame, GraduationCap, ShieldAlert, TrendingUp, Wallet } from "lucide-react";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { CountUp } from "@/components/ui/delight/CountUp";
import { cn } from "@/lib/utils";
import { CONTRACTING_PROFILE_PATH } from "@/lib/contractingLinks";

/**
 * The top of My Finances (2026-12-08, Sam: "it doesn't include overrides... it should look cool, aggressive").
 * Licensed + Ethos: your real money this year = your deals plus overrides, chargeback balance, deals to save.
 * Unlicensed or no Ethos contract: $100 referral per deal, and what those deals would have paid licensed
 * (70% comp, 6-month advance) so the license and the contract feel like money left on the table.
 */
type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

export type MoneyExtras = {
  ok: boolean;
  referral_lane: boolean; licensed: boolean; ethos_contract: boolean;
  chargebacks: { outstanding: number; outstanding_count: number; covered: number; covered_count: number };
  at_risk: { lapse_pending: number; exposure: number };
  deals: { pending: number; at_risk: number; active: number; lapsed: number; pending_ap: number };
  referral: { deals: number; ap: number; earned: number; potential_advance: number };
};
type Overview = { kpis?: { ytd?: number; mtd?: number }; commission_types?: { direct_ytd?: number; override_pending?: number } };

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format;

async function call<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

function Stat({ label, value, tone, sub, icon, format = usd }: { label: string; value: number; tone: "gold" | "green" | "red" | "amber"; sub?: string; icon: ReactNode; format?: (n: number) => string }) {
  const color = { gold: "text-amber-300", green: "text-emerald-300", red: "text-red-400", amber: "text-orange-300" }[tone];
  return (
    <div className="galaxy-money__stat rounded-2xl border border-white/10 bg-black/30 p-4 backdrop-blur">
      <p className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-white/60">{icon}{label}</p>
      <p className={cn("mt-1 text-3xl font-black tabular-nums sm:text-4xl", color)}><CountUp value={value} format={format} /></p>
      {sub ? <p className="mt-1 text-sm text-white/70">{sub}</p> : null}
    </div>
  );
}

export function MoneyHero({ onViewPolicies }: { onViewPolicies: () => void }) {
  const extras = useQuery({ queryKey: ["galaxy-money-extras"], queryFn: () => call<MoneyExtras>("galaxy_my_money_extras"), staleTime: 60_000 });
  const overview = useQuery({ queryKey: ["finances-overview", "mine"], queryFn: () => call<Overview>("finances_overview", { p_scope: "mine" }), staleTime: 60_000 });
  const x = extras.data;
  if (extras.isError) return <p role="alert" className="mb-4 text-sm text-red-400">Your money summary did not load. The tabs below still work.</p>;
  if (!x || !x.ok) return null;

  const own = overview.data?.commission_types?.direct_ytd ?? 0;
  const overrides = overview.data?.commission_types?.override_pending ?? 0;
  const total = overview.data?.kpis?.ytd ?? own + overrides;
  const save = x.deals.pending + x.deals.at_risk + x.at_risk.lapse_pending;

  return (
    // bg-gradient-card-allow:finances-money-hero shadow-glow-allow:finances-money-hero (Sam 2026-12-08: aggressive branded hero)
    <section aria-label="Your money" className="galaxy-money mb-6 overflow-hidden rounded-3xl border border-amber-400/30 bg-gradient-to-br from-zinc-950 via-zinc-900 to-amber-950/60 p-5 text-white shadow-[0_0_60px_-15px_rgba(251,191,36,0.45)] sm:p-7">
      {x.referral_lane ? (
        <>
          <p className="flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-amber-300"><Flame className="size-4" aria-hidden />Referral money</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <Stat label="Referral earned" value={x.referral.earned} tone="green" icon={<Wallet className="size-3.5" aria-hidden />}
              sub={`${x.referral.deals} deal${x.referral.deals === 1 ? "" : "s"} × $100 · ${usd(x.referral.ap)} AP`} />
            <Stat label="Licensed + Ethos would pay" value={x.referral.potential_advance} tone="gold" icon={<TrendingUp className="size-3.5" aria-hidden />}
              sub="70% comp, 6-month advance on the same deals" />
            <Stat label="Left on the table" value={Math.max(x.referral.potential_advance - x.referral.earned, 0)} tone="red" icon={<AlertTriangle className="size-3.5" aria-hidden />}
              sub={!x.licensed ? "Get licensed to keep the full commission" : "Get your Ethos contract to keep the full commission"} />
          </div>
          <Link to={!x.licensed ? "/get-licensed" : CONTRACTING_PROFILE_PATH} className="mt-4 inline-flex min-h-11 items-center gap-2 rounded-xl bg-amber-400 px-4 font-bold text-black transition-transform hover:-translate-y-0.5 active:scale-95">
            <GraduationCap className="size-4" aria-hidden />{!x.licensed ? "Finish your license" : "Get your Ethos contract"}
          </Link>
        </>
      ) : (
        <>
          <p className="flex items-center gap-2 text-sm font-bold uppercase tracking-widest text-amber-300"><Flame className="size-4" aria-hidden />Your money this year</p>
          {/* shadow-glow-allow:finances-money-total */}
          <p className="mt-1 text-5xl font-black tabular-nums text-amber-300 drop-shadow-[0_0_18px_rgba(251,191,36,0.5)] sm:text-6xl"><CountUp value={total} format={usd} /></p>
          <p className="mt-1 text-sm text-white/75">Your deals {usd(own)}{overrides > 0 ? <> · <b className="text-emerald-300">Overrides {usd(overrides)}</b></> : null} · estimated from posted production</p>
        </>
      )}
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Stat label="Chargeback balance" value={x.chargebacks.outstanding} tone={x.chargebacks.outstanding > 0 ? "red" : "green"} icon={<ShieldAlert className="size-3.5" aria-hidden />}
          sub={x.chargebacks.outstanding > 0 ? `${x.chargebacks.outstanding_count} outstanding${x.chargebacks.covered > 0 ? ` · ${usd(x.chargebacks.covered)} already covered` : ""}` : x.chargebacks.covered > 0 ? `Clear. ${usd(x.chargebacks.covered)} covered so far` : "Clear. Keep it that way"} />
        <button type="button" onClick={onViewPolicies} className="text-left transition-transform hover:-translate-y-0.5 active:scale-[.99]">
          <Stat label={save > 0 ? "Deals to save now" : "Deals in force"} value={save > 0 ? x.deals.pending_ap + x.at_risk.exposure : x.deals.active} tone={save > 0 ? "amber" : "green"} format={save > 0 ? usd : (n: number) => Math.round(n).toLocaleString()}
            icon={<AlertTriangle className="size-3.5" aria-hidden />}
            sub={save > 0 ? `${x.deals.pending} pending · ${x.deals.at_risk} at risk · ${x.at_risk.lapse_pending} about to lapse. Tap to act` : `${x.deals.active} active policies. Nothing at risk`} />
        </button>
      </div>
    </section>
  );
}
