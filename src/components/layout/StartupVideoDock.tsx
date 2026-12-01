import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Pause, Play, Volume2, VolumeX, X } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { areDealCelebrationsSuppressed, subscribeDealCelebrationSuppression } from "@/lib/dealCelebrations";
import { isDemoMode, subscribeDemoMode } from "@/lib/demoMode";
import { ONBOARDING_VIDEO } from "@/lib/onboardingMedia";

const shown = new Set<string>();

export default function StartupVideoDock() {
  const { user, isLoading, effectiveMode } = useAuth();
  const { isPreviewing } = useRolePreview();
  const demo = useSyncExternalStore(subscribeDemoMode, isDemoMode, isDemoMode);
  const suppressed = useSyncExternalStore(subscribeDealCelebrationSuppression, areDealCelebrationsSuppressed, areDealCelebrationsSuppressed);
  const [owner, setOwner] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const video = useRef<HTMLVideoElement>(null);
  const preview = useRef(true);
  const userId = user?.id;
  const eligible = !!userId && !isLoading && !demo && !suppressed && !isPreviewing
    && ["admin", "agency_owner", "manager", "agent"].includes(effectiveMode);

  useEffect(() => {
    if (!eligible || !userId || shown.has(userId)) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      window.clearTimeout(timer);
      if (document.visibilityState !== "visible") return;
      timer = window.setTimeout(() => {
        shown.add(userId);
        preview.current = true;
        setMuted(true);
        setOwner(userId);
      }, 4600);
    };
    start();
    document.addEventListener("visibilitychange", start);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", start);
    };
  }, [eligible, userId]);

  useEffect(() => {
    if (!eligible) setOwner(null);
  }, [eligible]);

  useEffect(() => {
    if (!owner) return;
    const closePreview = window.setTimeout(() => { if (preview.current) setOwner(null); }, 24_000);
    return () => window.clearTimeout(closePreview);
  }, [owner]);

  useEffect(() => {
    const pause = () => { if (document.visibilityState === "hidden") video.current?.pause(); };
    document.addEventListener("visibilitychange", pause);
    return () => document.removeEventListener("visibilitychange", pause);
  }, []);

  if (!eligible || owner !== userId) return null;
  const togglePlayback = () => {
    const player = video.current;
    if (!player) return;
    preview.current = false;
    if (player.paused) void player.play().catch(() => setPlaying(false));
    else player.pause();
  };
  const toggleSound = () => {
    const player = video.current;
    if (!player) return;
    player.volume = 0.18;
    player.muted = !player.muted;
    setMuted(player.muted);
    if (!player.muted && player.paused) {
      preview.current = false;
      void player.play().catch(() => setPlaying(false));
    }
  };

  return (
    <aside aria-label="Galaxy meeting and training briefing"
      className="fixed right-3 top-20 z-40 w-44 overflow-hidden rounded-lg border border-border bg-card sm:right-5 sm:w-56">
      <div className="flex items-center justify-between gap-1 pl-2">
        <span className="text-xs font-semibold">Meeting & training briefing</span>
        <button type="button" aria-label="Close the briefing" className="grid size-10 shrink-0 place-items-center text-muted-foreground"
          onClick={() => setOwner(null)}><X className="size-4" aria-hidden="true" /></button>
      </div>
      <video ref={video} src={ONBOARDING_VIDEO.src} poster={ONBOARDING_VIDEO.poster} autoPlay={!window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches} playsInline muted={muted}
        className="aspect-video w-full bg-muted object-contain" aria-label={ONBOARDING_VIDEO.title}
        onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)}
        onError={() => setOwner(null)}
        onTimeUpdate={(event) => { if (preview.current && event.currentTarget.currentTime >= 16) event.currentTarget.pause(); }} />
      <div className="flex items-center gap-1 px-1">
        <button type="button" aria-label={playing ? "Pause briefing" : "Play briefing"} className="grid size-10 place-items-center"
          onClick={togglePlayback}>{playing ? <Pause className="size-4" /> : <Play className="size-4" />}</button>
        <button type="button" aria-label={muted ? "Enable low-volume audio" : "Mute briefing"} className="grid size-10 place-items-center"
          onClick={toggleSound}>{muted ? <VolumeX className="size-4" /> : <Volume2 className="size-4" />}</button>
      </div>
    </aside>
  );
}
