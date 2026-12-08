import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Activity, Flame, TrendingDown, TrendingUp, Trophy } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { playSoundEffect } from "@/lib/soundEngine";
import { compactMoney, linePoints, pace, pulseSignal, readPulse, type PulseData, type PulseSignal } from "@/lib/galaxyPulse";
import { cn } from "@/lib/utils";
import "./pulse-ticker.css";

const POLL_MS = 60_000;
const W = 320; const H = 64;
const shortDay = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const SOUND: Record<PulseSignal, Parameters<typeof playSoundEffect>[0] | null> = { none: null, up: "pop", passed_yesterday: "fanfare", best_in_window: "celebrate", goal: "deal" };
const FLASH_COPY: Record<PulseSignal, string> = { none: "", up: "Deal in. Line moving.", passed_yesterday: "Yesterday is beaten.", best_in_window: "Best day in two weeks.", goal: "GOAL. Daily target hit." };

/**
 * Agency pulse (Sam, 2026-12-08): "show them a graph that's going up or down, highly volatile, give them dopamine
 * for success." One cached RPC a minute, the same cadence as the hype bar. The line is the last 14 days of written
 * AP; today sits at the right end and the colour follows today against yesterday. When a poll shows the line
 * moved, a sound plays (gesture-unlocked, same engine as the deal cheer) and the card flashes for a few seconds.
 * Agency totals only; no one's personal dollars.
 */
export function PulseTicker({ className }: { className?: string }) {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ["galaxy-pulse", user?.id], enabled: Boolean(user?.id),
    queryFn: async () => { const { data, error } = await supabase.rpc("galaxy_pulse"); if (error) throw error; return readPulse(data); },
    staleTime: POLL_MS - 5_000, refetchInterval: POLL_MS, refetchIntervalInBackground: false, retry: 1,
  });
  const data = query.data ?? null;
  const prev = useRef<PulseData | null>(null);
  const [signal, setSignal] = useState<PulseSignal>("none");
  useEffect(() => {
    if (!data) return;
    const s = pulseSignal(prev.current, data);
    prev.current = data;
    if (s === "none") return;
    setSignal(s);
    const sound = SOUND[s];
    if (sound) playSoundEffect(sound);
    const t = window.setTimeout(() => setSignal("none"), s === "up" ? 4_000 : 12_000);
    return () => window.clearTimeout(t);
  }, [data]);

  if (!data) return null;
  const delta = data.yesterday_ap > 0 ? data.today_ap / data.yesterday_ap - 1 : null;
  const up = data.today_ap >= data.yesterday_ap;
  const p = pace(data);
  const pts = linePoints(data.days, W, H);
  const path = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = pts.length ? `${path} L${pts[pts.length - 1][0].toFixed(1)} ${H} L${pts[0][0].toFixed(1)} ${H} Z` : "";
  const last = pts[pts.length - 1];
  const goalPct = Math.min(100, Math.round((data.today_ap / data.goal) * 100));
  return (
    <section aria-label="Agency pulse" className={cn("pulse-ticker", up ? "pulse-ticker--up" : "pulse-ticker--down", signal !== "none" && `pulse-ticker--flash pulse-ticker--${signal}`, className)}>
      <div className="pulse-ticker__head">
        <span className="pulse-ticker__title"><Activity className="h-4 w-4" aria-hidden /> Agency pulse</span>
        <span className="pulse-ticker__today" aria-live="polite">
          <strong>{compactMoney(data.today_ap)}</strong> today
          {delta !== null && <span className={cn("pulse-ticker__delta", up ? "pulse-ticker__delta--up" : "pulse-ticker__delta--down")}>
            {up ? <TrendingUp className="h-3.5 w-3.5" aria-hidden /> : <TrendingDown className="h-3.5 w-3.5" aria-hidden />}
            {`${delta >= 0 ? "+" : ""}${Math.round(delta * 100)}% vs yesterday`}
          </span>}
        </span>
      </div>
      <svg className="pulse-ticker__chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img"
        aria-label={`Written premium by day, last 14 days. Today ${compactMoney(data.today_ap)}, yesterday ${compactMoney(data.yesterday_ap)}, best ${compactMoney(data.best_ap)}.`}>
        {area && <path d={area} className="pulse-ticker__area" />}
        {path && <path d={path} className="pulse-ticker__line" fill="none" />}
        {last && <circle cx={last[0]} cy={last[1]} r="3.5" className="pulse-ticker__dot" />}
      </svg>
      <ul className="pulse-ticker__stats" aria-label="Pulse details">
        <li><span>Goal</span><strong>{goalPct}%</strong><small>of {compactMoney(data.goal)}</small></li>
        <li><span>Pace</span><strong className={cn(p !== null && p >= 0 ? "pulse-ticker__good" : "pulse-ticker__bad")}>{p === null ? "—" : `${p >= 0 ? "+" : ""}${Math.round(p * 100)}%`}</strong><small>vs a normal day at this hour</small></li>
        <li><span><Trophy className="h-3.5 w-3.5" aria-hidden /> Best</span><strong>{compactMoney(data.best_ap)}</strong><small>{data.best_day ? shortDay.format(new Date(data.best_day + "T00:00:00Z")) : "14 days"}</small></li>
        <li><span><Flame className="h-3.5 w-3.5" aria-hidden /> Streak</span><strong>{data.goal_streak_days}</strong><small>{data.goal_streak_days === 1 ? "day at goal" : "days at goal"}</small></li>
      </ul>
      {signal !== "none" && <p className="pulse-ticker__flash-copy" role="status">{FLASH_COPY[signal]}</p>}
    </section>
  );
}
