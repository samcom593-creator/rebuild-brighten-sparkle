import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { useNativeVideoRecovery } from "@/hooks/useNativeVideoRecovery";

interface Props {
  media: { title: string; src: string; poster?: string; backupSrc?: string; captions?: string };
  start: number;
  autoPlay?: boolean;
  checkpointSeconds?: number;
  durationSeconds?: number;
  onCheckpoint: (seconds: number, ended: boolean) => Promise<number | null>;
}

export function RequiredTrainingVideo({ media, start, autoPlay = false, checkpointSeconds = 5, durationSeconds, onCheckpoint }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const playback = useNativeVideoRecovery(media.src, video);
  const saved = useRef(start);
  const watched = useRef(start);
  const pending = useRef<number | null>(null);
  const attempted = useRef(start);
  const endAt = useRef<number | null>(null);
  const saving = useRef(false);
  const mounted = useRef(true);
  const failedSave = useRef(false);
  const [saveError, setSaveError] = useState(false);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function checkpoint(position: number) {
    pending.current = Math.max(position, pending.current ?? 0);
    if (saving.current) return;
    saving.current = true;
    try {
      while (mounted.current && pending.current !== null) {
        const requested = pending.current;
        attempted.current = requested;
        pending.current = null;
        const confirmed = await onCheckpoint(requested, requested === endAt.current);
        if (!mounted.current) return;
        if (confirmed === null) return;
        saved.current = confirmed;
        if (confirmed < requested) {
          // Restore the last confirmed point after a long disconnect or suspended tab.
          pending.current = null;
          if (video.current) {
            watched.current = durationSeconds ? confirmed * video.current.duration / durationSeconds : confirmed;
            video.current.currentTime = watched.current;
          }
        }
        failedSave.current = false;
        setSaveError(false);
      }
    } catch {
      if (mounted.current) {
        pending.current = null;
        failedSave.current = true;
        setSaveError(true);
        video.current?.pause();
      }
    } finally {
      saving.current = false;
    }
  }

  function record(video: HTMLVideoElement, finish = false) {
    if (video.seeking || !Number.isFinite(video.duration) || failedSave.current) return;
    for (let i = 0; i < video.played.length; i++) {
      if (video.played.start(i) <= watched.current + 0.3) {
        watched.current = Math.max(watched.current, video.played.end(i));
      }
    }
    const atEnd = finish && watched.current >= video.duration - 0.3;
    const length = durationSeconds ?? Math.ceil(video.duration);
    const observed = durationSeconds ? watched.current * durationSeconds / video.duration : watched.current;
    const position = atEnd ? length : Math.min(length - 1, Math.floor(observed));
    if (atEnd) endAt.current = position;
    if (atEnd || position >= saved.current + checkpointSeconds || (video.paused && position > saved.current)) {
      void checkpoint(position);
    }
  }

  return (
    <div className="space-y-3">
      <video ref={video} autoPlay={autoPlay} controls playsInline preload="metadata" poster={media.poster} aria-label={media.title}
        className="aspect-video w-full rounded-xl bg-black"
        onLoadedMetadata={({ currentTarget }) => {
          watched.current = durationSeconds ? saved.current * currentTarget.duration / durationSeconds : saved.current;
          currentTarget.currentTime = watched.current;
        }}
        onCanPlay={playback.onCanPlay} onError={playback.onError}
        onPlay={({ currentTarget }) => {
          if (failedSave.current) { currentTarget.pause(); return; }
          void checkpoint(saved.current);
        }}
        onSeeked={({ currentTarget }) => {
          // Let the native seek settle before restoring the furthest watched position.
          if (currentTarget.currentTime > watched.current + 0.3) currentTarget.currentTime = watched.current;
        }}
        onRateChange={({ currentTarget }) => { if (currentTarget.playbackRate > 2) currentTarget.playbackRate = 2; }}
        onTimeUpdate={({ currentTarget }) => record(currentTarget)}
        onPause={({ currentTarget }) => record(currentTarget)}
        onEnded={({ currentTarget }) => record(currentTarget, true)}>
        <source src={media.src} type="video/mp4" />
        {media.backupSrc && <source src={media.backupSrc} type="video/mp4" />}
        {media.captions && <track src={media.captions} kind="captions" srcLang="en" label="English" />}
      </video>
      {playback.failed && <div role="alert" className="space-y-2"><p>The recording couldn’t load. Your place is saved.</p><Button onClick={playback.retry}>Reload video</Button></div>}
      {saveError && <div role="alert" className="space-y-2"><p>Galaxy couldn’t save your place. Reconnect and retry to continue.</p>
        <Button onClick={() => void checkpoint(attempted.current)}>Retry saving progress</Button></div>}
    </div>
  );
}
