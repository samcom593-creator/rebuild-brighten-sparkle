import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { MY_STATS_KEY, money, pct, talkTime, type MyDialerStats } from "@/lib/galaxyDialerAnalytics";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

/** An agent's own dialing numbers for today and the week, on the dialer's start screen. Their numbers only, never the team's. */
export function GalaxyMyNumbers() {
  const q = useQuery({
    queryKey: MY_STATS_KEY, refetchInterval: 60_000, staleTime: 30_000, retry: 1,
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
  return (
    <section className="gmn" aria-label="My numbers">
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
