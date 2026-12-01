import { useEffect, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { ProductionSpotlightSequence } from "./ProductionSpotlightSequence";
import { useAuth } from "@/hooks/useAuth";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { useRolePreview } from "@/hooks/useRolePreview";
import { supabase } from "@/integrations/supabase/client";
import { areDealCelebrationsSuppressed, subscribeDealCelebrationSuppression } from "@/lib/dealCelebrations";
import { isDemoMode, subscribeDemoMode } from "@/lib/demoMode";
import { parseTeamBoard, type TeamBoardRow } from "@/lib/leaderboardBoard";
import { addDays } from "@/lib/scoreboardPeriod";
import { hasSeenProductionIntro, rememberProductionIntro } from "./productionSpotlightSeen";

export default function DailyCloserIntro() {
  const { user, isLoading, effectiveMode } = useAuth();
  const { isPreviewing } = useRolePreview();
  const today = useBusinessToday();
  const demo = useSyncExternalStore(subscribeDemoMode, isDemoMode, isDemoMode);
  const suppressed = useSyncExternalStore(subscribeDealCelebrationSuppression, areDealCelebrationsSuppressed, areDealCelebrationsSuppressed);
  const key = user?.id;
  const dayKey = key ? `${key}:${today}` : null;
  const [active, setActive] = useState<{ key: string; rows: (TeamBoardRow & { name: string })[] } | null>(null);
  const eligible = !!key && !isLoading && !demo && !suppressed && !isPreviewing
    && ["admin", "agency_owner", "manager", "agent"].includes(effectiveMode);
  const query = useQuery({
    queryKey: ["daily-closer-intro", user?.id, today],
    enabled: eligible && !!key && !hasSeenProductionIntro(key, today),
    staleTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("leaderboard_team_board" as never, {
        p_start: addDays(today, -1), p_end: today,
      } as never);
      if (error) throw error;
      const board = parseTeamBoard(data);
      return board.access === "team" ? board.rows.filter((row): row is TeamBoardRow & { name: string } => Boolean(row.name) && row.ap > 0) : [];
    },
  });

  useEffect(() => {
    const rows = query.data;
    if (!eligible || !key || !dayKey || !rows?.length) return;
    const show = () => {
      if (document.visibilityState !== "visible" || hasSeenProductionIntro(key, today)) return;
      rememberProductionIntro(key, today);
      setActive({ key: dayKey, rows });
    };
    show();
    document.addEventListener("visibilitychange", show);
    return () => document.removeEventListener("visibilitychange", show);
  }, [eligible, key, dayKey, query.data, today]);

  useEffect(() => {
    if (!active) return;
    const stop = () => { if (document.visibilityState === "hidden") setActive(null); };
    document.addEventListener("visibilitychange", stop);
    return () => {
      document.removeEventListener("visibilitychange", stop);
    };
  }, [active]);

  if (!eligible || !active || active.key !== dayKey) return null;
  const leaders = active.rows.map(row => ({ id: row.agentKey, name: row.name, ap: row.ap, deals: row.deals }));
  return <ProductionSpotlightSequence key={active.key} result={{
    day: addDays(today, -1), leaders, producer: { ...leaders[0], photo_url: active.rows[0].avatarUrl },
  }} onClose={() => setActive(null)} />;
}
