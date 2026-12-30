import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { isDemoMode, subscribeDemoMode } from "@/lib/demoMode";
import {
  HYPE_MESSAGE_MS, HYPE_POLL_MS, HYPE_REPLAY_MS, PHASE_COPY, compactMoney, eventKey, eventLine,
  hypePhase, progressPct, readHypeBar, type HypeEvent, type HypePhase,
} from "@/lib/hypeBar";
import "./hype-bar.css";

export const HYPE_BAR_QUERY_KEY = "galaxy-hype-bar";

function usePhase(): HypePhase {
  const [phase, setPhase] = useState<HypePhase>(() => hypePhase());
  useEffect(() => {
    const t = window.setInterval(() => setPhase(hypePhase()), 30_000);
    return () => window.clearInterval(t);
  }, []);
  return phase;
}

/** Slim, in-flow strip at the top of every signed-in page. One cached RPC a minute. */
export default function HypeBar() {
  const { user } = useAuth();
  const { isPreviewing } = useRolePreview();
  const demo = useSyncExternalStore(subscribeDemoMode, isDemoMode, isDemoMode);
  const phase = usePhase();
  const enabled = Boolean(user?.id) && !isPreviewing && !demo && phase !== "off";
  const query = useQuery({
    queryKey: [HYPE_BAR_QUERY_KEY, user?.id],
    enabled,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("galaxy_hype_bar" as never);
      if (error) throw error;
      return readHypeBar(data);
    },
    staleTime: HYPE_POLL_MS - 5_000,
    refetchInterval: HYPE_POLL_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });

  const [current, setCurrent] = useState<HypeEvent | null>(null);
  const queue = useRef<HypeEvent[]>([]);
  const seen = useRef<Set<string>>(new Set());
  const running = useRef(false);
  const lastReplay = useRef(0);
  const timer = useRef<number | undefined>();
  const data = query.data;

  const pump = useCallback(() => {
    if (document.visibilityState === "hidden") queue.current = [];
    const next = queue.current.shift() ?? null;
    setCurrent(next);
    running.current = Boolean(next);
    if (next) timer.current = window.setTimeout(pump, HYPE_MESSAGE_MS);
  }, []);

  useEffect(() => {
    if (!data) return;
    const fresh = data.events.filter(e => !seen.current.has(eventKey(e)));
    fresh.forEach(e => seen.current.add(eventKey(e)));
    const now = Date.now();
    if (fresh.length) {
      queue.current.push(...fresh.slice(0, 4).reverse());
      lastReplay.current = now;
    } else if (data.events.length && now - lastReplay.current > HYPE_REPLAY_MS) {
      queue.current.push(...data.events.slice(0, 3));
      lastReplay.current = now;
    }
    if (!running.current) pump();
  }, [data, pump]);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  if (!enabled || !data) return null;
  const pct = progressPct(data);
  const hit = pct >= 100;
  return (
    <div className={`hype-bar hype-bar--${phase}${hit ? " hype-bar--hit" : ""}`} role="status" aria-live="polite">
      <span className="hype-bar__live" aria-hidden="true">{phase === "urgent" ? "Last call" : phase === "lunch" ? "Close" : "Live"}</span>
      {phase === "urgent" && <span className="hype-bar__flag" aria-hidden="true">🏁</span>}
      <div className="hype-bar__lane">
        {current
          ? <span key={eventKey(current) + ":" + (current.at ?? "")} className={`hype-bar__name hype-bar__name--${current.k}`}>
              <i aria-hidden="true">{current.k === "hire" ? "🤝" : current.k === "lead" ? "⚡" : "🔥"}</i>{eventLine(current)}
            </span>
          : <span className="hype-bar__copy">{PHASE_COPY[phase]}</span>}
      </div>
      {data.mine && (
        <span className="hype-bar__mine" title="Your goals today">
          Today: {compactMoney(data.mine.ap)} · {data.mine.referrals} ref · {data.mine.hires} hire{data.mine.hires === 1 ? "" : "s"}
        </span>
      )}
      {data.progress !== null && data.goal !== null && (
        <div className="hype-bar__goal" aria-label={`Team ${compactMoney(data.progress)} of ${compactMoney(data.goal)} today`}>
          <span className="hype-bar__amount">{compactMoney(data.progress)}<small> / {compactMoney(data.goal)}</small></span>
          <span className="hype-bar__track"><span className="hype-bar__fill" style={{ width: `${pct}%` }} /></span>
        </div>
      )}
      {phase === "urgent" && <span className="hype-bar__flag hype-bar__flag--end" aria-hidden="true">🏁</span>}
    </div>
  );
}
