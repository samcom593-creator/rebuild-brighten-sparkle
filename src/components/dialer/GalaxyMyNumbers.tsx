import { Trophy, Zap } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { dialerPoints } from "@/lib/dialerPoints";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { MY_STATS_KEY, money, pct, talkTime, type MyDialerStats } from "@/lib/galaxyDialerAnalytics";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

/** An agent's own dialing numbers for today and the week, on the dialer's start screen. Their numbers only, never the team's. */
export function GalaxyMyNumbers({ compact = false }: { compact?: boolean }) {
  const { user } = useAuth();
  const q = useQuery({
    queryKey: [...MY_STATS_KEY, user?.id], enabled: Boolean(user?.id), refetchInterval: 60_000, staleTime: 30_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_my_dialer_stats");
      if (error) throw new Error(error.message);
      return data as MyDialerStats;
    },
  });
  const d = q.data;
  if (!d || !d.ok) return null;
  const t = d.today, w = d.week;
  const quiet = t.dials === 0 && w.dials === 0;
  const points = dialerPoints(t);
  const { level, next } = points;
  const milestone = (
    <section className="dialer-progress" aria-label="Daily dialer points">
      <div className="dialer-progress__head">
        <span><Zap size={15} aria-hidden /> {level.name}</span>
        <strong>{points.total.toLocaleString()} <small>PTS TODAY</small></strong>
      </div>
      {next ? <>
        <progress aria-label={`Progress to ${next.name}`} max={next.at - level.at} value={points.total - level.at} />
        <p>{next.at - points.total} points to {next.name}</p>
      </> : <p><Trophy size={14} aria-hidden /> Top gear earned</p>}
      {!compact && <details><summary>How you earn points</summary>
        <ul><li>5 dials · 1 point, up to 10 daily</li>
          <li>Call lasting 60+ seconds · 3 points, up to 60 daily</li>
          <li>Deal in your production record · 50 points</li></ul>
      </details>}
    </section>
  );
  if (compact) return milestone;
  return (
    <section className="gmn" aria-label="My numbers">
      {milestone}
      <p className="gmn__head">My numbers</p>
      {quiet ? <p className="gmn__note">Your first dial starts the count.</p> : (
        <>
          <dl className="gmn__row">
            <div><dt>Today</dt><dd>{t.dials.toLocaleString()}<small>dials</small></dd></div>
            <div><dd>{t.convos}<small>conversations</small></dd></div>
            <div><dd>{talkTime(t.talk_s)}<small>talking</small></dd></div>
            <div className={t.deals > 0 ? "is-money" : ""}><dd>{t.deals}<small>{t.deals === 1 ? "deal" : "deals"}{t.ap > 0 ? ` · ${money(t.ap)}` : ""}</small></dd></div>
            {d.rank_today && d.dialers_today ? <div className={d.rank_today === 1 ? "is-money" : ""}><dd>#{d.rank_today}<small>of {d.dialers_today} dialing</small></dd></div> : null}
          </dl>
          <p className="gmn__week">This week: {w.dials.toLocaleString()} dials, {w.convos} conversations, {w.deals} {w.deals === 1 ? "deal" : "deals"}{w.ap > 0 ? ` (${money(w.ap)})` : ""}{w.convos > 0 ? `, closing ${pct(w.close_rate)} of conversations` : ""}.</p>
        </>
      )}
    </section>
  );
}
