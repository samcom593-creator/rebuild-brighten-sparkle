import { useEffect, useRef, useState, type SyntheticEvent } from "react";
import { track } from "@/lib/analytics";

const MARKS = [25, 50, 75] as const;
type FullscreenVideo = HTMLVideoElement & { webkitDisplayingFullscreen?: boolean; webkitExitFullscreen?: () => void };

/** Records how far a visitor got in a public video, once per mark, and says when it has ended. */
export function useVslProgress(source: string, analyticsId: string) {
  const sent = useRef(new Set<number>());
  const [ended, setEnded] = useState(false);
  useEffect(() => {
    sent.current = new Set();
    setEnded(false);
  }, [source]);

  const mark = (percent: number) => {
    if (sent.current.has(percent)) return;
    sent.current.add(percent);
    track("hero_vsl_progress", { video: analyticsId, position: "vsl", percent });
  };

  return {
    ended,
    onPlay: () => setEnded(false),
    onTimeUpdate: (event: SyntheticEvent<HTMLVideoElement>) => {
      const { currentTime, duration } = event.currentTarget;
      if (!(duration > 0)) return;
      for (const percent of MARKS) if ((currentTime / duration) * 100 >= percent) mark(percent);
    },
    onEnded: (event: SyntheticEvent<HTMLVideoElement>) => {
      mark(100);
      setEnded(true);
      // The next step sits on the page, so leave the phone's full-screen player.
      const video = event.currentTarget as FullscreenVideo;
      if (video.webkitDisplayingFullscreen) video.webkitExitFullscreen?.();
      else if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined); // empty-catch-allow:refused-exit-leaves-player-as-is
    },
  };
}
