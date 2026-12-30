import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { FIELD_GUIDE, LICENSED_FIRST_TAPS, LICENSED_HANDOFF } from "@/lib/onboardingMedia";
import { TapWalkthroughVideo } from "./TapWalkthroughVideo";

import { Link } from "react-router-dom";
import { useOptionalAuth } from "@/hooks/useAuth";
import { useTeamHuddle } from "@/hooks/useTeamHuddle";
import { teamHuddleSentence } from "@/lib/teamHuddle";
import { readOrientation, type OrientationStatus } from "@/lib/orientationProgress";
import { RequiredOrientationFilm } from "./RequiredOrientationFilm";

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

export function LicensedHandoff({ onContinue, agentEmail }: { onContinue: () => void; agentEmail: string }) {
  const auth = useOptionalAuth();
  const { huddle } = useTeamHuddle();
  const hireId = auth?.user?.email && auth.user.email.toLowerCase() === agentEmail.trim().toLowerCase() ? auth.user.id : null;
  const [receipt, setReceipt] = useState<{ userId: string; status: OrientationStatus } | null>(null);
  const progress = hireId && receipt?.userId === hireId ? receipt.status : null;
  // A manager can fill in a public form for someone else. Only credit the hire's own session.
  useEffect(() => {
    let active = true;
    if (hireId) void readOrientation().then(status => {
      if (active) setReceipt({ userId: hireId, status });
    }).catch(() => { if (active) setReceipt(null); });
    return () => { active = false; };
  }, [hireId]);
  return (
    <section aria-label="Your contracting handoff" className="space-y-3 rounded-xl border border-primary/25 bg-card p-4">
      <TapWalkthroughVideo film={LICENSED_FIRST_TAPS} />
      <h2 className="text-lg font-semibold">{LICENSED_HANDOFF.title}</h2>
      <p className="text-sm">Your assigned MGN link opens after the video. Complete your profile and the 21 assigned courses. Your manager can help with any requested carrier releases.</p>
      {progress?.film === "licensed-handoff"
        ? <RequiredOrientationFilm film="licensed-handoff" start={progress.position} autoPlay
            onAdvance={onContinue} />
        : <AgentTrainingVideo film={LICENSED_HANDOFF} autoPlay onEnded={onContinue} />}
      <p className="text-sm text-muted-foreground">
        {teamHuddleSentence(huddle)} Top producers recommend joining early.
        {" "}Stay on as long as you like. Agents have lead access every day during permitted calling hours.
      </p>
      <Button type="button" onClick={onContinue}>Continue to MGN</Button>
      <p className="text-sm">After contracting, return to Galaxy to finish <Link className="underline" to={FIELD_GUIDE.path}>{FIELD_GUIDE.title}</Link>.</p>
    </section>
  );
}
