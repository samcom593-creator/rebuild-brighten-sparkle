import { Link } from "react-router-dom";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { usePageTitle } from "@/hooks/usePageTitle";
import { useTeamHuddle } from "@/hooks/useTeamHuddle";
import { ONBOARDING_VIDEO, rememberOnboardingVideoWatched } from "@/lib/onboardingMedia";
import { teamHuddleSentence } from "@/lib/teamHuddle";

/**
 * Sam, 2026-12-09: the onboarding video replaces the onboarding call. Every post-hire email and the old
 * booking address land here. One video, then the three things to do today.
 */
const FIRST_STEPS = [
  { title: "Sign in and add your photo", body: "Agents with a photo are in the running for the daily Agent Spotlight. One agent goes in front of the whole team every day." },
  { title: "Join Slack and Discord", body: "#announcements is the official feed. #general is where the team talks. Live dials run in the Discord voice rooms. Your invites are in your welcome email." },
] as const;

export default function Welcome() {
  usePageTitle("Your onboarding · Galaxy Financial");
  // MP-316: the huddle line comes from the one setting (src/lib/teamHuddle.ts), in the reader's own time zone.
  const { huddle } = useTeamHuddle();
  const TODAY = [...FIRST_STEPS, { title: "Be in the team huddle", body: `${teamHuddleSentence(huddle)} Be early.` }];
  return (
    <main className="mx-auto min-h-screen max-w-4xl px-3 pb-12 sm:px-6">
      <header className="flex min-h-20 items-center border-b border-border">
        <Link to="/" aria-label="Galaxy Financial home"><GalaxyLogo className="h-12 w-auto" /></Link>
      </header>
      <p className="mt-6 text-xs font-extrabold uppercase tracking-[0.18em] text-primary">Start here · {ONBOARDING_VIDEO.durationLabel}</p>
      <h1 className="mt-2 text-3xl font-black leading-tight sm:text-4xl">{ONBOARDING_VIDEO.title}</h1>
      <p className="mt-2 text-base text-foreground/80">{ONBOARDING_VIDEO.description}</p>
      <div className="relative mt-5 aspect-video overflow-hidden rounded-xl border border-primary/40 bg-black">
        <video
          controls
          playsInline
          preload="metadata"
          poster={ONBOARDING_VIDEO.poster}
          aria-label={ONBOARDING_VIDEO.title}
          onEnded={rememberOnboardingVideoWatched}
          onTimeUpdate={event => {
            const video = event.currentTarget;
            if (video.duration > 0 && video.currentTime / video.duration >= 0.9) rememberOnboardingVideoWatched();
          }}
          className="absolute inset-0 h-full w-full bg-black object-contain"
        >
          <source src={ONBOARDING_VIDEO.src} type="video/mp4" />
          <source src={ONBOARDING_VIDEO.backupSrc} type="video/mp4" />
          <track kind="captions" src={ONBOARDING_VIDEO.captions} srcLang="en" label="English" />
          Your browser cannot play this video. Use a current browser to continue.
        </video>
      </div>
      <h2 className="mt-8 text-xl font-extrabold">Do these three things today</h2>
      <ol className="mt-3 grid gap-3 sm:grid-cols-3">
        {TODAY.map((step, index) => (
          <li key={step.title} className="rounded-xl border border-primary/40 bg-black p-4">
            <span className="font-mono text-xs font-bold text-primary">{String(index + 1).padStart(2, "0")}</span>
            <p className="mt-1 font-bold">{step.title}</p>
            <p className="mt-1 text-sm text-foreground/80">{step.body}</p>
          </li>
        ))}
      </ol>
      <Link to="/login" className="mt-6 inline-flex min-h-12 items-center rounded-full bg-primary px-6 text-sm font-extrabold uppercase tracking-wider text-primary-foreground">
        Sign in to Galaxy
      </Link>
    </main>
  );
}
