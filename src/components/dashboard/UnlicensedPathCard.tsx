import { useQuery } from "@tanstack/react-query";
import { GlassCard } from "@/components/ui/glass-card";
import { supabase } from "@/integrations/supabase/client";

/**
 * What an unlicensed hire sees first on Home, in Sam's words (2026-12-25): "it should be very clear to
 * them if they're unlicensed, they can produce, but obviously due to regulations, we can't pay them
 * for insurance."
 *
 * PART 1 always shows: start today, no insurance commission until licensed, and the call rule.
 * PART 2 (the $100 referral and covered licensing) shows only while the site flag
 * system_settings.unlicensed_referral_offer_enabled is exactly "true". The flag ships OFF and has no
 * row; it is switched on only once the licensing attorney's review is on file. Any read failure
 * keeps part 2 closed.
 */
export const UNLICENSED_OFFER_FLAG = "unlicensed_referral_offer_enabled";
export const UNLICENSED_CALL_RULE = "Book the call and hand it to a licensed agent. No products, prices or carriers until you're licensed.";

export function UnlicensedPathCard() {
  const offer = useQuery({
    queryKey: ["site-flag", UNLICENSED_OFFER_FLAG],
    staleTime: 300_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.from("system_settings").select("value").eq("key", UNLICENSED_OFFER_FLAG).maybeSingle();
      if (error) return false;
      return String((data as { value?: unknown } | null)?.value ?? "").trim() === "true";
    },
  });
  return (
    <GlassCard data-testid="unlicensed-path" className="space-y-3 border-tone-gold/40 p-4">
      <div className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Not licensed yet</p>
        <h2 className="text-lg font-bold">You can start today.</h2>
      </div>
      <ul className="list-disc space-y-1.5 pl-5 text-sm">
        <li>You can produce before your license comes in.</li>
        <li>Because of insurance regulations, we can't pay you insurance commission until you are licensed.</li>
        <li>Anybody you are able to call, you flip to a licensed agent.</li>
      </ul>
      <p className="rounded-md border border-border bg-muted/40 p-3 text-sm font-semibold">{UNLICENSED_CALL_RULE}</p>
      {offer.data === true ? (
        <div data-testid="unlicensed-offer" className="space-y-1.5 text-sm">
          <p><strong>$100 referral</strong> for each call you flip that becomes a sale.</p>
          <p>Do 3 of those and we cover your tests, fingerprints and everything else, head to toe of your licensing.</p>
        </div>
      ) : null}
    </GlassCard>
  );
}
