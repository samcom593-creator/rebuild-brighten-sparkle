import { useState } from "react";
import { Button } from "@/components/ui/button";
import { LICENSED_HANDOFF } from "@/lib/onboardingMedia";

type Film = { src: string; poster: string; title: string; captions: string };

export function AgentTrainingVideo({ film, autoPlay = false, onEnded }: {
  film: Film; autoPlay?: boolean; onEnded?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="space-y-2">
      <video controls playsInline autoPlay={autoPlay} preload="metadata" poster={film.poster}
        aria-label={film.title} onEnded={onEnded} onError={() => setFailed(true)}
        className="aspect-video w-full rounded-xl bg-black">
        <source src={film.src} type="video/mp4" onError={() => setFailed(true)} />
        <track kind="captions" src={film.captions} srcLang="en" label="English" />
      </video>
      {failed && <p className="text-sm text-muted-foreground">Video unavailable. <a className="underline" href={film.src}>Open the recording</a> or continue below.</p>}
    </div>
  );
}

export function LicensedHandoff({ onContinue }: { onContinue: () => void }) {
  return (
    <section aria-label="Your contracting handoff" className="space-y-3 rounded-xl border border-primary/25 bg-card p-4">
      <h2 className="text-lg font-semibold">{LICENSED_HANDOFF.title}</h2>
      <p className="text-sm">Your assigned MGN link opens after the video. Complete your profile and the 21 assigned courses. Your manager can help with any requested carrier releases.</p>
      <AgentTrainingVideo film={LICENSED_HANDOFF} autoPlay onEnded={onContinue} />
      <p className="text-sm text-muted-foreground">Full training starts Monday at 10 a.m. Central. Top producers recommend joining early. Stay on team calls as long as you like. Agents have lead access Monday through Sunday during permitted calling hours.</p>
      <Button type="button" onClick={onContinue}>Continue to MGN</Button>
    </section>
  );
}
