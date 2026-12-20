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
import { hasSeenProductionIntro, productionIntroVisit, rememberProductionIntro } from "./productionSpotlightSeen";

export default function DailyCloserIntro() {
  const { user, session, isLoading, effectiveMode } = useAuth();
  const { isPreviewing } = useRolePreview();
  const today = useBusinessToday();
  const visit = productionIntroVisit(today, session?.access_token);
  const demo = useSyncExternalStore(subscribeDemoMode, isDemoMode, isDemoMode);
  const suppressed = useSyncExternalStore(subscribeDealCelebrationSuppression, areDealCelebrationsSuppressed, areDealCelebrationsSuppressed);
  const key = user?.id;
  const dayKey = key ? `${key}:${visit}` : null;
  const [active, setActive] = useState<{ key: string; rows: (TeamBoardRow & { name: string })[]; team: { amount: number; deals: number } | null } | null>(null);
  const eligible = !!key && !isLoading && !demo && !suppressed && !isPreviewing
    && ["admin", "agency_owner", "manager", "agent"].includes(effectiveMode);
  const query = useQuery({
    queryKey: ["daily-closer-intro", user?.id, today],
    enabled: eligible && !!key && !hasSeenProductionIntro(key, visit),
    staleTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("leaderboard_team_board" as never, {
        p_start: addDays(today, -1), p_end: today,
      } as never);
      if (error) throw error;
      const board = parseTeamBoard(data);
      const rows = board.access === "team" ? board.rows.filter((row): row is TeamBoardRow & { name: string } => Boolean(row.name) && row.ap > 0) : [];
      // The headline is the same team number the leaderboard shows for that day. It is never added up in the browser.
      let team: { amount: number; deals: number } | null = null;
      if (rows.length) {
        const total = await supabase.rpc("galaxy_recognition_total", { p_start: addDays(today, -1), p_end: today });
        const value = total.data as { amount?: unknown; deals?: unknown; scope?: unknown } | null;
        // Only the owner's agency figure belongs under the agency's closers. Anyone else's total is their own
        // hierarchy (Sam 12-19: no agency-wide production for agents), so the intro shows the closers alone.
        if (!total.error && value && value.scope === "agency" && typeof value.amount === "number" && typeof value.deals === "number") team = { amount: value.amount, deals: value.deals };
      }
      return { rows, team };
    },
  });

  useEffect(() => {
    const rows = query.data?.rows;
    const team = query.data?.team ?? null;
    if (!eligible || !key || !dayKey || !rows?.length) return;
    const show = () => {
      if (document.visibilityState !== "visible" || hasSeenProductionIntro(key, visit)) return;
      rememberProductionIntro(key, visit);
      setActive({ key: dayKey, rows, team });
    };
    show();
    document.addEventListener("visibilitychange", show);
    return () => document.removeEventListener("visibilitychange", show);
  }, [eligible, key, dayKey, query.data, today, visit]);

  if (!eligible || !active || active.key !== dayKey) return null;
  const leaders = active.rows.map(row => ({ id: row.agentKey, name: row.name, ap: row.ap, deals: row.deals }));
  return <ProductionSpotlightSequence key={active.key} result={{
    day: addDays(today, -1), leaders, producer: { ...leaders[0], photo_url: active.rows[0].avatarUrl },
    team_total: active.team?.amount ?? null, team_deals: active.team?.deals ?? null,
  }} onClose={() => { if (key) rememberProductionIntro(key, visit); setActive(null); }} />;
}
