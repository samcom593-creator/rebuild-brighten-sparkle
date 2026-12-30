import { useQuery } from "@tanstack/react-query";
import { Eye, EyeOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useAuth } from "@/hooks/useAuth";
import { useHiddenCards } from "@/hooks/useHiddenCards";
import { supabase } from "@/integrations/supabase/client";

/**
 * The agent's own production for the current quarter (Sam, 2026-12-25: "a card for the quarter that
 * shows their AP production, which they can hide and unhide").
 *
 * The number is the viewer's own posted annual premium from public.galaxy_my_quarter(), which counts
 * with the same function as the team board. It takes no arguments, so it can only ever answer for the
 * person signed in. Hidden or shown is saved per person (user_dashboard_prefs.hidden_cards).
 */
export const QUARTER_CARD_KEY = "home.quarter-production";
const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

type Quarter = { amount: number; deals: number; start: string; end: string };

/** "Q4 2026 · Oct 1 to Dec 31" from the server's start (first day) and end (first day of the next quarter). */
export function quarterWords(start: string, end: string): string {
  const first = new Date(`${start}T00:00:00Z`);
  const last = new Date(new Date(`${end}T00:00:00Z`).getTime() - 86_400_000);
  return `Q${Math.floor(first.getUTCMonth() / 3) + 1} ${first.getUTCFullYear()} · ${day.format(first)} to ${day.format(last)}`;
}

export function QuarterProductionCard() {
  const { user } = useAuth();
  const { isHidden, hide, show, loaded } = useHiddenCards();
  const hidden = isHidden(QUARTER_CARD_KEY);
  const query = useQuery({
    queryKey: ["my-quarter-production", user?.id],
    enabled: Boolean(user?.id),
    staleTime: 60_000,
    queryFn: async (): Promise<Quarter> => {
      const { data, error } = await supabase.rpc("galaxy_my_quarter" as never);
      if (error) throw error;
      const row = data as unknown as Partial<Quarter> | null;
      if (!row || typeof row.amount !== "number" || typeof row.deals !== "number" || typeof row.start !== "string" || typeof row.end !== "string") {
        throw new Error("Quarter production unavailable");
      }
      return { amount: row.amount, deals: row.deals, start: row.start, end: row.end };
    },
  });
  // Until the saved choice is known, show neither the number nor the hidden row: a hidden number never flashes.
  if (!user?.id || !loaded) return null;

  if (hidden) {
    return (
      <GlassCard data-testid="quarter-card" className="flex items-center justify-between gap-3 p-4">
        <p className="text-sm text-muted-foreground">Your quarter production is hidden.</p>
        <Button type="button" variant="outline" className="min-h-11 gap-2" onClick={() => show(QUARTER_CARD_KEY)}>
          <Eye className="h-4 w-4" aria-hidden /> Show
        </Button>
      </GlassCard>
    );
  }

  return (
    <GlassCard data-testid="quarter-card" className="flex items-start justify-between gap-3 p-4">
      <div className="min-w-0 space-y-1">
        <h2 className="text-sm font-bold">Your production this quarter</h2>
        {query.isError ? (
          <p role="status" className="text-sm">Could not load your quarter.{" "}
            <button className="font-semibold underline" type="button" onClick={() => void query.refetch()}>Retry</button>
          </p>
        ) : query.data ? (
          <>
            <p className="text-3xl font-bold tabular-nums" data-testid="quarter-amount">{dollars.format(query.data.amount)}</p>
            <p className="text-xs text-muted-foreground">
              {quarterWords(query.data.start, query.data.end)} · {query.data.deals.toLocaleString()} {query.data.deals === 1 ? "sale" : "sales"} posted · annual premium
            </p>
          </>
        ) : <p className="text-sm text-muted-foreground">Loading your quarter…</p>}
      </div>
      <Button type="button" variant="outline" className="min-h-11 shrink-0 gap-2" onClick={() => hide(QUARTER_CARD_KEY)}>
        <EyeOff className="h-4 w-4" aria-hidden /> Hide
      </Button>
    </GlassCard>
  );
}
