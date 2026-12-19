import { useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Camera, Pause, Play, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";

// Sam 2026-12-09: one agent a day gets the spotlight. A profile photo is required to be
// picked, so the card also tells the viewer where they stand. Names and deal counts only.
export interface AgentSpotlight {
  day: string;
  agent_id: string;
  name: string;
  first_name: string;
  photo_url: string | null;
  stats: { deals_7?: number; deals_30?: number } | null;
  advice: { quote: string; audio_url: string | null; said_on: string | null; source: string | null } | null;
}

export interface AgentSpotlightPayload {
  spotlight: AgentSpotlight | null;
  viewer: { is_spotlight: boolean; in_line: boolean; photo_needed: boolean };
}

export const PROFILE_PHOTO_PATH = "/dashboard/settings";

const deals = (count: number) => `${count} deal${count === 1 ? "" : "s"}`;

/** Sam 2026-12-18: never a public zero. An empty string means the card shows no stats line. */
export function spotlightStatsLine(stats: AgentSpotlight["stats"]): string {
  const week = stats?.deals_7 ?? 0;
  const month = Math.max(stats?.deals_30 ?? 0, week);
  if (month <= 0) return "";
  return week > 0 ? `${deals(week)} in the last 7 days. ${month} in the last 30.` : `${deals(month)} in the last 30 days.`;
}

export function AgentSpotlightCard() {
  const { user } = useAuth();
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const query = useQuery({
    queryKey: ["agent-spotlight", user?.id],
    enabled: !!user?.id,
    staleTime: 10 * 60 * 1000,
    refetchOnWindowFocus: false,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("get_agent_spotlight" as never);
      if (error) throw error;
      return data as unknown as AgentSpotlightPayload;
    },
  });

  // Recognition never blocks Home: no card while loading, on an error, or before the first pick.
  const spotlight = query.data?.spotlight;
  if (!spotlight) return null;
  const viewer = query.data.viewer;
  const advice = spotlight.advice;

  const toggle = () => {
    const player = audio.current;
    if (!player) return;
    if (player.paused) void player.play().catch(() => setPlaying(false));
    else player.pause();
  };

  return (
    <GlassCard className="agent-spotlight border-primary/50 bg-primary/5 p-4" data-testid="agent-spotlight">
      <div className="flex flex-wrap items-start gap-4">
        <div className="h-20 w-20 shrink-0 overflow-hidden rounded-full border-2 border-primary bg-primary/10">
          {spotlight.photo_url
            ? <img src={spotlight.photo_url} alt={spotlight.name} className="h-full w-full object-cover" loading="lazy" />
            : <span className="flex h-full w-full items-center justify-center text-2xl font-bold text-primary" aria-hidden="true">{spotlight.first_name.slice(0, 1)}</span>}
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <p className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-[0.18em] text-primary">
            <Star className="h-3.5 w-3.5" aria-hidden="true" /> Agent Spotlight
          </p>
          <h2 className="text-xl font-bold leading-tight">{spotlight.name}</h2>
          {spotlightStatsLine(spotlight.stats) && <p className="text-sm font-semibold">{spotlightStatsLine(spotlight.stats)}</p>}
          {advice?.quote && (
            <figure className="mt-2 border-l-2 border-primary pl-3">
              <blockquote className="text-sm italic leading-relaxed">“{advice.quote}”</blockquote>
              {advice.audio_url && (
                <figcaption className="mt-2">
                  <Button type="button" variant="outline" size="sm" className="min-h-10" onClick={toggle} aria-pressed={playing}>
                    {playing ? <Pause className="mr-1.5 h-4 w-4" aria-hidden="true" /> : <Play className="mr-1.5 h-4 w-4" aria-hidden="true" />}
                    {playing ? "Pause" : `Hear ${spotlight.first_name} say it`}
                  </Button>
                  <audio ref={audio} src={advice.audio_url} preload="none"
                    onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
                </figcaption>
              )}
            </figure>
          )}
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-primary/20 pt-3 text-sm">
        {viewer.is_spotlight ? (
          <p className="font-semibold">That's you today. The whole team is looking at this.</p>
        ) : viewer.photo_needed ? (
          <>
            <p className="font-semibold">You have deals on the board but no photo. Add one and you're in line.</p>
            <Button asChild size="sm" className="min-h-10">
              <Link to={PROFILE_PHOTO_PATH}><Camera className="mr-1.5 h-4 w-4" aria-hidden="true" /> Add your photo</Link>
            </Button>
          </>
        ) : viewer.in_line ? (
          <p className="font-semibold">You're in line. Keep deals on the board.</p>
        ) : (
          <p>A new agent every day. Deals on the board and a photo on your profile put you in line.</p>
        )}
      </div>
    </GlassCard>
  );
}
