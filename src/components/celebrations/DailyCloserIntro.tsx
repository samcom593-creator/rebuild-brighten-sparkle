import { useEffect, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowUpRight, Trophy, X } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { useRolePreview } from "@/hooks/useRolePreview";
import { supabase } from "@/integrations/supabase/client";
import { areDealCelebrationsSuppressed, subscribeDealCelebrationSuppression } from "@/lib/dealCelebrations";
import { isDemoMode, subscribeDemoMode } from "@/lib/demoMode";
import { parseTeamBoard, type TeamBoardRow } from "@/lib/leaderboardBoard";
import { addDays } from "@/lib/scoreboardPeriod";
import { DailyProductionSpotlight } from "./DailyProductionSpotlight";
import "./daily-closer-intro.css";

const shownInSession = new Set<string>();
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function seen(key: string, today: string) {
  if (shownInSession.has(`${key}:${today}`)) return true;
  try { return localStorage.getItem(key) === today; } catch { return false; }
}

export default function DailyCloserIntro() {
  const { user, isLoading, effectiveMode } = useAuth();
  const { isPreviewing } = useRolePreview();
  const today = useBusinessToday();
  const demo = useSyncExternalStore(subscribeDemoMode, isDemoMode, isDemoMode);
  const suppressed = useSyncExternalStore(subscribeDealCelebrationSuppression, areDealCelebrationsSuppressed, areDealCelebrationsSuppressed);
  const key = user ? `galaxy-daily-closers:${user.id}` : null;
  const dayKey = key ? `${key}:${today}` : null;
  const [active, setActive] = useState<{ key: string; rows: TeamBoardRow[] } | null>(null);
  const eligible = !!key && !isLoading && !demo && !suppressed && !isPreviewing
    && ["admin", "agency_owner", "manager", "agent"].includes(effectiveMode);
  const query = useQuery({
    queryKey: ["daily-closer-intro", user?.id, today],
    enabled: eligible && !!key && !seen(key, today),
    staleTime: 60 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("leaderboard_team_board" as never, {
        p_start: addDays(today, -1), p_end: today,
      } as never);
      if (error) throw error;
      const board = parseTeamBoard(data);
      return board.access === "team" ? board.rows.filter((row) => row.name && row.ap > 0).slice(0, 4) : [];
    },
  });

  useEffect(() => {
    const rows = query.data;
    if (!eligible || !key || !dayKey || !rows?.length) return;
    const show = () => {
      if (document.visibilityState !== "visible" || seen(key, today)) return;
      shownInSession.add(dayKey);
      try {
        localStorage.setItem(key, today);
      } catch { /* The in-memory record still prevents repeat playback in this tab. */ } // empty-catch-allow:storage-may-be-disabled
      setActive({ key: dayKey, rows });
    };
    show();
    document.addEventListener("visibilitychange", show);
    return () => document.removeEventListener("visibilitychange", show);
  }, [eligible, key, dayKey, query.data, today]);

  useEffect(() => {
    if (!active) return;
    const stop = () => { if (document.visibilityState === "hidden") setActive(null); };
    const timer = window.setTimeout(() => setActive(null), 4100);
    document.addEventListener("visibilitychange", stop);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [active]);

  if (eligible && query.isSuccess && query.data.length === 0) return <DailyProductionSpotlight />;
  if (!eligible || !active || active.key !== dayKey) return null;
  const [winner, ...finalists] = active.rows;
  return (
    <aside className="daily-closer-intro" aria-label="Yesterday’s top producers">
      <div className="daily-closer-panel">
        <header><Trophy aria-hidden="true" /><span>Yesterday’s top producers</span></header>
        <button type="button" aria-label="Skip producer intro" onClick={() => setActive(null)}><X aria-hidden="true" /></button>
        <div className="daily-closer-winner" role="status">
          <span>01</span><div><b>{winner.name}</b><small>{winner.deals} {winner.deals === 1 ? "deal" : "deals"}</small></div>
          <strong>{money.format(winner.ap)}</strong>
        </div>
        {finalists.length > 0 && <ol aria-hidden="true">
          {finalists.map((row) => <li key={row.agentKey}>
            <span>{String(row.rank).padStart(2, "0")}</span><b>{row.name}</b><ArrowUpRight aria-hidden="true" />
          </li>)}
        </ol>}
      </div>
    </aside>
  );
}
