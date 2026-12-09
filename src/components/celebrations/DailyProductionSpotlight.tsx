import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { looseSupabase } from "@/lib/looseSupabase";
import { ProductionSpotlightSequence, type ProductionSpotlight } from "./ProductionSpotlightSequence";
import { hasSeenProductionIntro, productionIntroVisit, rememberProductionIntro } from "./productionSpotlightSeen";

type Spotlight = ProductionSpotlight & { show_on: string };
export function DailyProductionSpotlight({ fallback = null }: { fallback?: ReactNode } = {}) {
  const { user, session } = useAuth();
  const today = useBusinessToday();
  const visit = productionIntroVisit(today, session?.access_token);
  const userId = user?.id;
  const seenKey = userId && `${userId}:${visit}`;
  const [active, setActive] = useState<{ key: string; result: Spotlight } | null>(null);
  const query = useQuery({
    queryKey: ["daily-production-spotlight", user?.id, today],
    enabled: Boolean(userId && !hasSeenProductionIntro(userId, visit)),
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<Spotlight>("get_daily_production_spotlight");
      if (error) throw error;
      return data;
    },
  });

  useEffect(() => {
    const result = query.data;
    if (!seenKey || result?.show_on !== today || !result.producer?.name || !(result.producer.ap > 0)) return;
    function showIfVisible() {
      if (!userId || !seenKey || !result || document.visibilityState !== "visible" || hasSeenProductionIntro(userId, visit)) return;
      // Remembered the moment it shows: a reload or sign-in mid-board must not start it over.
      rememberProductionIntro(userId, visit);
      setActive({ key: seenKey, result });
    }
    showIfVisible();
    document.addEventListener("visibilitychange", showIfVisible);
    return () => document.removeEventListener("visibilitychange", showIfVisible);
  }, [query.data, seenKey, userId, today, visit]);

  if (!user) return null;
  if (!active || active.key !== seenKey) {
    const unavailable = query.isError || (query.isSuccess && !query.data);
    return unavailable && userId && !hasSeenProductionIntro(userId, visit) ? fallback : null;
  }
  return <ProductionSpotlightSequence key={active.key} result={active.result} onClose={() => { if (userId) rememberProductionIntro(userId, visit); setActive(null); }} />;
}
