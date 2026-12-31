import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import "./galaxy-guide.css";
import { useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { usePageTitle } from "@/hooks/usePageTitle";
import { motion } from "framer-motion";
import {
  Crown,
  PlayCircle,
  FileText,
  GraduationCap,
  Calendar,
  CheckCircle2,
  BookOpen,
  ArrowRight,
  DollarSign,
  Clock,
  ShieldCheck,
  LifeBuoy,
  Circle,
  Download,
  ArrowUpRight,
  Sparkles,
} from "lucide-react";
import { GradientButton } from "@/components/ui/gradient-button";
import { GlassCard } from "@/components/ui/glass-card";
import { Badge } from "@/components/ui/badge";
import { LICENSING_COST, SCHEDULING_LINKS } from "@/lib/apexConfig";
import { LICENSING_VIDEO } from "@/lib/licensingMedia";
import { LICENSED_FIRST_TAPS, ONBOARDING_VIDEO, UNLICENSED_FIRST_TAPS } from "@/lib/onboardingMedia";
import { TapWalkthroughVideo } from "@/components/onboarding/TapWalkthroughVideo";
import { supabase } from "@/integrations/supabase/client";
import { StateLicensingCosts } from "@/components/landing/StateLicensingCosts";
import { VideoPlaybackError } from "@/components/media/VideoPlaybackError";
import { useNativeVideoRecovery } from "@/hooks/useNativeVideoRecovery";
import { helpRequestHref, type HelpNeed } from "@/lib/helpRequest";

// Existing partner/course/document URLs (previously hard-coded in this page).
// Kept identical so no live behavior regresses for applicants clicking through.
const LICENSING_DOCUMENT_URL =
  "https://docs.google.com/document/d/1WBN_bh7Tl6IkhdXwQvrUa6Q58xmV9As_q048aKAeyNg/edit?usp=sharing";
const XCEL_COURSE_URL_FALLBACK = "https://partners.xcelsolutions.com/afe";

// Applicant progress snapshot — only real columns from applications table.
// If the applicant is not authenticated (RLS blocks the read) we render
// every step as "Not yet started" — never fake completion.
interface ApplicantProgress {
  course_purchased_at: string | null;
  course_started_at: string | null;
  exam_scheduled_at: string | null;
  exam_passed_at: string | null;
  fingerprints_submitted_at: string | null;
  fingerprint_done: boolean | null;
  licensed_at: string | null;
  license_status: string | null;
  license_progress: string | null;
  first_name: string | null;
}

function LicensingVideoPlayer({ onEnded }: { onEnded: () => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const playback = useNativeVideoRecovery(LICENSING_VIDEO.src, videoRef);
  return (
    <div className="space-y-3">
      <div className="relative aspect-video overflow-hidden rounded-xl border border-primary/25 bg-black shadow-[0_18px_60px_hsl(var(--primary)/0.12)]">
        <video
          ref={videoRef}
          controls
          playsInline
          preload="metadata"
          poster={LICENSING_VIDEO.poster}
          aria-label={LICENSING_VIDEO.title}
          onEnded={onEnded}
          onError={event => { if (event.target === event.currentTarget) playback.onError(); }}
          onCanPlay={playback.onCanPlay}
          className="absolute inset-0 h-full w-full bg-black object-contain"
        >
          <source src={LICENSING_VIDEO.src} type="video/mp4" />
          <source src={LICENSING_VIDEO.backupSrc} type="video/mp4" onError={playback.onError} />
          <track kind="captions" src={LICENSING_VIDEO.captions} srcLang="en" label="English" />
          Your browser cannot play this video. Open the licensing roadmap in a
          current browser to continue.
        </video>
      </div>
      {playback.failed && <VideoPlaybackError source={LICENSING_VIDEO.src} onRetry={playback.retry} />}
    </div>
  );
}

// Try to fetch progress. If email isn't provided or RLS blocks the read
// we resolve to null — every checklist item then renders as "Not yet started".
async function fetchApplicantProgress(
  applicationId: string | null,
  email: string | null,
): Promise<ApplicantProgress | null> {
  if (!applicationId && !email) return null;
  const query = supabase
    .from("applications")
    .select(
      "course_purchased_at,course_started_at,exam_scheduled_at,exam_passed_at,fingerprints_submitted_at,fingerprint_done,licensed_at,license_status,license_progress,first_name",
    )
    .limit(1);
  const scoped = applicationId
    ? query.eq("id", applicationId)
    : query.eq("email", email!.toLowerCase());
  const { data, error } = await scoped.maybeSingle();
  if (error || !data) return null;
  return data as ApplicantProgress;
}

// Ordered checklist mapping — each key maps to a real timestamp column.
const CHECKLIST: Array<{
  key: keyof Pick<
    ApplicantProgress,
    | "course_purchased_at"
    | "course_started_at"
    | "exam_scheduled_at"
    | "fingerprints_submitted_at"
    | "licensed_at"
  >;
  label: string;
  hint: string;
}> = [
  { key: "course_purchased_at", label: "Application", hint: "Your application is in" },
  { key: "course_started_at", label: "Study", hint: "Course launched" },
  { key: "exam_scheduled_at", label: "Exam booking", hint: "State exam scheduled" },
  { key: "fingerprints_submitted_at", label: "Fingerprints", hint: "Fingerprints on file" },
  { key: "licensed_at", label: "License issued", hint: "You're licensed" },
];

function stepStatus(
  progress: ApplicantProgress | null,
  key: (typeof CHECKLIST)[number]["key"],
): { done: boolean; ts: string | null } {
  if (!progress) return { done: false, ts: null };
  const raw = progress[key];
  // fingerprints_submitted_at is nullable but fingerprint_done boolean may
  // be true independently on the row — treat either signal as complete.
  if (key === "fingerprints_submitted_at" && progress.fingerprint_done) {
    return { done: true, ts: raw ?? null };
  }
  return { done: !!raw, ts: raw ?? null };
}

const TRUST_CARDS: Array<{
  icon: typeof DollarSign;
  title: string;
  detail: string;
  tint: string;
  iconClass: string;
  /** MP-316: a card that promises help opens a tracked help request instead of naming a person with no number. */
  help?: { need: HelpNeed; label: string };
}> = [
  {
    icon: DollarSign,
    // WP2: no claim about who pays until Sam answers N1 (LICENSING_COST is the one source).
    title: LICENSING_COST.title,
    detail: LICENSING_COST.short,
    tint: "border-amber-500/25 bg-amber-500/[0.03]",
    iconClass: "text-amber-400",
  },
  {
    icon: Clock,
    title: "2–4 Week Timeline",
    detail: "From enrollment to license issued.",
    tint: "border-primary/25 bg-primary/[0.03]",
    iconClass: "text-primary",
  },
  {
    icon: BookOpen,
    title: "Full Training Provided",
    detail: "Scripts, playbooks, live closes.",
    tint: "border-info/30 bg-info/[0.03]",
    iconClass: "text-info",
  },
  {
    icon: ShieldCheck,
    title: "Ask Before You Buy",
    detail: "Talk to us before you spend anything.",
    tint: "border-emerald-500/25 bg-emerald-500/[0.03]",
    iconClass: "text-emerald-400",
  },
  {
    icon: LifeBuoy,
    title: "Support Through Exam",
    detail: "Stuck at any step? Send us a help request.",
    tint: "border-purple-500/25 bg-purple-500/[0.03]",
    iconClass: "text-purple-400",
    help: { need: "licensing", label: "Get help" },
  },
];

const POST_LICENSE_STEPS = [
  { title: "Contracting", detail: "Carrier appointments start" },
  { title: "Training", detail: "Product + sales onboarding" },
  { title: "Field Onboarding", detail: "Shadow live closes" },
  { title: "First Sales Activity", detail: "Dial + write your first policy" },
];

export default function GetLicensed() {
  usePageTitle("How to Get Your Life Insurance License · Galaxy Financial");
  const [searchParams] = useSearchParams();
  const applicationId = searchParams.get("applicationId");
  const email = searchParams.get("email");
  // MP-316: an applicant (link from their application) asks on their status page, where recruiting staff
  // answer (ApplicantAskBot). A signed-in team member opens a tracked Support Desk request.
  const helpHref = (need: HelpNeed) => applicationId ? `/status/${encodeURIComponent(applicationId)}#ask` : helpRequestHref(need);
  const [progress, setProgress] = useState<ApplicantProgress | null>(null);
  const [loading, setLoading] = useState<boolean>(!!(applicationId || email));
  const onboardingVideoRef = useRef<HTMLVideoElement>(null);
  const onboardingPlayback = useNativeVideoRecovery(ONBOARDING_VIDEO.src, onboardingVideoRef);

  useEffect(() => {
    const targetId = decodeURIComponent(window.location.hash.replace(/^#/, ""));
    if (!targetId) return;
    const timer = window.setTimeout(() => {
      document.getElementById(targetId)?.scrollIntoView({ block: "start" });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    let cancelled = false;
    if (!applicationId && !email) {
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }
    (async () => {
      const snap = await fetchApplicantProgress(applicationId, email);
      if (cancelled) return;
      setProgress(snap);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [applicationId, email]);

  const isLicensed = !!progress?.licensed_at || progress?.license_status === "licensed";

  const courseUrl = email
    ? `${XCEL_COURSE_URL_FALLBACK}?email=${encodeURIComponent(email)}`
    : XCEL_COURSE_URL_FALLBACK;

  // "Book Your Onboarding Call" must book the onboarding call (Milver), not the
  // 1-on-1 prospect call it pointed at until 2026-09-07 — the config names
  // SCHEDULING_LINKS.onboarding as the canonical post-hire call.
  const onboardingCallUrl = SCHEDULING_LINKS.onboarding;
  const firstName = progress?.first_name?.trim();

  const startOnboardingVideo = () => {
    const video = onboardingVideoRef.current;
    document.getElementById("galaxy-onboarding")?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
    if (!video) return;
    video.currentTime = 0;
    void video.play().catch(() => undefined); // empty-catch-allow:controls-remain-as-fallback
  };

  return (
    <main className="galaxy-guide min-h-screen bg-background py-6 sm:py-10 px-3 sm:px-4">
      <div className="absolute inset-0 pointer-events-none bg-[radial-gradient(ellipse_at_top,hsl(168_84%_42%/0.08)_0%,transparent_55%)]" />

      <motion.div
        initial={{ opacity: 0, y: 12 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.4 }}
        className="w-full max-w-5xl mx-auto relative z-10"
      >
        {/* Header */}
        <header className="galaxy-guide-intro text-center mb-8 sm:mb-10">
          <Link to="/" className="inline-flex items-center gap-2 mb-5">
            <GalaxyLogo className="h-12 w-auto" />
          </Link>
          <h1 className="text-2xl sm:text-3xl md:text-4xl font-bold mb-3 leading-tight">
            {firstName ? (
              <>
                {firstName}, here&apos;s how to get your{" "}
                <span className="gradient-text">Life Insurance License</span>
              </>
            ) : (
              <>
                How to Get Your{" "}
                <span className="gradient-text">Life Insurance License</span>
              </>
            )}
          </h1>
          <p className="text-sm sm:text-base text-muted-foreground max-w-2xl mx-auto">
            Watch the two videos in order, then follow the guide and course
            steps. Galaxy keeps the whole path in one place.
          </p>
          {isLicensed ? (
            <div className="mt-4 inline-flex items-center gap-2 rounded-full border border-emerald-500/40 bg-emerald-500/10 px-3 py-1 text-[13px] font-semibold text-emerald-300">
              <CheckCircle2 className="h-3.5 w-3.5" />
              License on file — jump to Once Licensed below
            </div>
          ) : null}
        </header>

        <TapWalkthroughVideo film={isLicensed ? LICENSED_FIRST_TAPS : UNLICENSED_FIRST_TAPS} className="mx-auto mb-4 max-w-xl" />

        {/* Step 1 — canonical licensing video */}
        <GlassCard
          id="licensing-video"
          className="mb-4 scroll-mt-4 overflow-hidden border border-primary/25 p-4 sm:p-6"
        >
          <div className="grid items-center gap-5 lg:grid-cols-[minmax(0,0.72fr)_minmax(0,1.45fr)] lg:gap-7">
            <div>
              <div className="mb-4 flex items-center gap-3">
                <span className="font-mono text-[13px] tracking-wider text-primary/80">01</span>
                <span className="h-px flex-1 bg-border/40" />
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15">
                  <PlayCircle className="h-5 w-5 text-primary" />
                </span>
              </div>
              <div className="mb-3 flex flex-wrap gap-2">
                <Badge variant="outline" className="border-primary/35 text-primary">Watch first</Badge>
                <Badge variant="outline" className="border-border/50 text-muted-foreground">2026 process</Badge>
                <Badge variant="outline" className="border-border/50 text-muted-foreground">
                  <Clock className="mr-1 h-3 w-3" />
                  {LICENSING_VIDEO.durationLabel}
                </Badge>
              </div>
              <h2 className="text-xl font-bold leading-tight sm:text-2xl">
                {LICENSING_VIDEO.title}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                {LICENSING_VIDEO.description}
              </p>
              <div className="mt-5 rounded-lg border border-border/40 bg-muted/15 p-3">
                <p className="text-[13px] font-semibold text-foreground">Your order after watching</p>
                <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
                  Check your state’s requirements for education, the exam, fingerprints and the application. Follow its order, then verify your active license.
                </p>
              </div>
            </div>
            <LicensingVideoPlayer onEnded={startOnboardingVideo} />
          </div>
        </GlassCard>

        {/* Step 2 — this follows the licensing walkthrough automatically. */}
        <GlassCard
          id="galaxy-onboarding"
          className="mb-4 scroll-mt-4 overflow-hidden border border-primary/25 p-4 sm:p-6"
        >
          <span id="apex-onboarding" aria-hidden="true" />
          <div className="grid items-center gap-5 lg:grid-cols-[minmax(0,0.72fr)_minmax(0,1.45fr)] lg:gap-7">
            <div>
              <div className="mb-4 flex items-center gap-3">
                <span className="font-mono text-[13px] tracking-wider text-primary/80">02</span>
                <span className="h-px flex-1 bg-border/40" />
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/15">
                  <Crown className="h-5 w-5 text-primary" />
                </span>
              </div>
              <div className="mb-3 flex flex-wrap gap-2">
                <Badge variant="outline" className="border-primary/35 text-primary">Watch next</Badge>
                <Badge variant="outline" className="border-border/50 text-muted-foreground">Starts when video 1 ends</Badge>
                <Badge variant="outline" className="border-border/50 text-muted-foreground">
                  <Clock className="mr-1 h-3 w-3" />
                  {ONBOARDING_VIDEO.durationLabel}
                </Badge>
              </div>
              <h2 className="text-xl font-bold leading-tight sm:text-2xl">
                {ONBOARDING_VIDEO.title}
              </h2>
              <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
                {ONBOARDING_VIDEO.description}
              </p>
              <div className="mt-5 rounded-lg border border-border/40 bg-muted/15 p-3">
                <p className="text-[13px] font-semibold text-foreground">What this covers</p>
                <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
                  Where to sign in, when to show up, your first week and where the training lives.
                </p>
              </div>
            </div>
            <div className="space-y-3">
              <div className="relative aspect-video overflow-hidden rounded-xl border border-primary/25 bg-black shadow-[0_18px_60px_hsl(var(--primary)/0.12)]">
                <video
                  ref={onboardingVideoRef}
                  controls
                  playsInline
                  preload="metadata"
                  poster={ONBOARDING_VIDEO.poster}
                  aria-label={ONBOARDING_VIDEO.title}
                  onError={event => { if (event.target === event.currentTarget) onboardingPlayback.onError(); }}
                  onCanPlay={onboardingPlayback.onCanPlay}
                  className="absolute inset-0 h-full w-full bg-black object-contain"
                >
                  <source src={ONBOARDING_VIDEO.src} type="video/mp4" />
                  <source src={ONBOARDING_VIDEO.backupSrc} type="video/mp4" onError={onboardingPlayback.onError} />
                  <track kind="captions" src={ONBOARDING_VIDEO.captions} srcLang="en" label="English" />
                  Your browser cannot play this video. Use a current browser to continue.
                </video>
              </div>
              {onboardingPlayback.failed && <VideoPlaybackError source={ONBOARDING_VIDEO.src} onRetry={onboardingPlayback.retry} />}
            </div>
          </div>
        </GlassCard>

        {/* Steps 3–4 — keep the next actions directly under both videos. */}
        <div id="licensing-actions" className="mb-6 grid grid-cols-1 gap-4 sm:mb-8 md:grid-cols-2">

          {/* Step 3 — Licensing Guide */}
          <GlassCard className="p-5 sm:p-6 flex flex-col">
            <div className="flex items-center gap-3 mb-3">
              <span className="text-[13px] font-mono tracking-wider text-primary/80">
                03
              </span>
              <span className="h-px flex-1 bg-border/40" />
              <span className="h-9 w-9 rounded-full bg-primary/15 flex items-center justify-center">
                <FileText className="h-5 w-5 text-primary" />
              </span>
            </div>
            <h2 className="font-bold text-base mb-1.5">
              Review Licensing Guide
            </h2>
            <p className="text-sm text-muted-foreground mb-4">
              Every step laid out in one document. Application through license
              issued.
            </p>

            <div className="flex flex-col gap-2 mb-4">
              <GradientButton asChild variant="outline" className="w-full h-11 text-sm">
                <a
                  href={LICENSING_DOCUMENT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <FileText className="h-4 w-4 mr-2" />
                  View Licensing Document
                  <ArrowUpRight className="h-3.5 w-3.5 ml-auto opacity-70" />
                </a>
              </GradientButton>
              <a
                href={LICENSING_DOCUMENT_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 items-center justify-center gap-1.5 text-[13px] text-muted-foreground hover:text-foreground transition-colors"
              >
                <Download className="h-3 w-3" />
                Or download a copy
              </a>
            </div>

            {/* Checklist — real column data or "Not yet started" */}
            <ul className="mt-auto space-y-1.5 rounded-md border border-border/40 bg-muted/10 p-3">
              {CHECKLIST.map((item) => {
                const { done, ts } = stepStatus(progress, item.key);
                return (
                  <li
                    key={item.key}
                    className="flex items-start gap-2 text-[13px]"
                    data-testid={`checklist-${item.key}`}
                  >
                    {done ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0 mt-0.5" />
                    ) : (
                      <Circle className="h-4 w-4 text-muted-foreground/60 shrink-0 mt-0.5" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className={
                            done
                              ? "text-emerald-300/90 font-medium"
                              : "text-foreground/85 font-medium"
                          }
                        >
                          {item.label}
                        </span>
                        <span
                          className={
                            done
                              ? "text-[13px] text-emerald-400/70 uppercase tracking-wider"
                              : "text-[13px] text-muted-foreground uppercase tracking-wider"
                          }
                        >
                          {loading
                            ? "Loading"
                            : done
                              ? "Complete"
                              : "Not yet started"}
                        </span>
                      </div>
                      {done && ts ? (
                        <p className="text-[13px] text-muted-foreground mt-0.5">
                          {new Date(ts).toLocaleDateString()}
                        </p>
                      ) : (
                        <p className="text-[13px] text-muted-foreground mt-0.5">
                          {item.hint}
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </GlassCard>

          {/* Step 4 — Course */}
          <GlassCard className="p-5 sm:p-6 flex flex-col">
            <div className="flex items-center gap-3 mb-3">
              <span className="text-[13px] font-mono tracking-wider text-primary/80">
                04
              </span>
              <span className="h-px flex-1 bg-border/40" />
              <span className="h-9 w-9 rounded-full bg-primary/15 flex items-center justify-center">
                <GraduationCap className="h-5 w-5 text-primary" />
              </span>
            </div>
            <h2 className="font-bold text-base mb-1.5">
              Complete Pre-Licensing Course
            </h2>
            <p className="text-sm text-muted-foreground mb-4">
              Check whether your state requires an approved course before the exam. {LICENSING_COST.short}
            </p>
            <p className="mb-4 rounded-md border border-primary/40 bg-primary/5 px-3 py-2 text-sm text-foreground" role="note">
              XCEL emails your course login within minutes of enrolling. Not there? Check Spam, Junk and Promotions and search
              for XCEL. Still nothing after 10 minutes?{" "}
              <Link className="font-semibold underline" to={helpHref("course-login")}>Send a help request</Link>
              {" "}and we will resend it.
            </p>

            {/* PKG3 (N1): the applicant's state fees with an as-of date; nothing without an application id. */}
            {applicationId ? (
              <div className="mb-4">
                <StateLicensingCosts applicationId={applicationId} />
              </div>
            ) : null}

            <div className="mt-auto space-y-3">
              <GradientButton asChild className="w-full h-12 text-sm">
                <a href={courseUrl} target="_blank" rel="noopener noreferrer">
                  <Sparkles className="h-4 w-4 mr-2" />
                  Start Your Course
                  <ArrowRight className="h-4 w-4 ml-auto" />
                </a>
              </GradientButton>
              <div className="rounded-md border border-border/40 bg-muted/20 p-3">
                <p className="text-[13px] uppercase tracking-wider text-muted-foreground font-semibold mb-1">
                  Included
                </p>
                <ul className="text-[13px] text-muted-foreground space-y-1">
                  <li className="flex items-center gap-1.5">
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                    Partner price on the course
                  </li>
                  <li className="flex items-center gap-1.5">
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                    Study plan + practice exams
                  </li>
                  <li className="flex items-center gap-1.5">
                    <CheckCircle2 className="h-3 w-3 text-emerald-400" />
                    Manager support through exam day
                  </li>
                </ul>
              </div>
              {/* support_email column doesn't exist in system_settings —
                  skip the support contact link rather than fake it. */}
            </div>
          </GlassCard>
        </div>

        {/* Trust cards row */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3 mb-6 sm:mb-8">
          {TRUST_CARDS.map((card) => {
            const Icon = card.icon;
            return (
              <div
                key={card.title}
                className={`rounded-md border p-3 sm:p-4 flex flex-col items-start gap-2 ${card.tint}`}
              >
                <span
                  className={`h-8 w-8 rounded-md bg-background/60 flex items-center justify-center ${card.iconClass}`}
                >
                  <Icon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[13px] sm:text-sm font-semibold leading-tight">
                    {card.title}
                  </p>
                  <p className="text-[13px] text-muted-foreground mt-1 leading-snug">
                    {card.detail}
                  </p>
                  {card.help ? (
                    <Link className="mt-2 inline-flex min-h-11 items-center text-xs font-semibold underline" to={helpHref(card.help.need)}>
                      {card.help.label}
                    </Link>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>

        {/* Once Licensed section — preview when unlicensed, active when
            licensed_at is set. Never hidden entirely (applicants should see
            what's coming). */}
        <GlassCard
          className={
            isLicensed
              ? "p-5 sm:p-8 border-2 border-emerald-500/40 bg-emerald-500/5"
              : "p-5 sm:p-8 border border-border/40"
          }
        >
          <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-5">
            <div>
              <div className="flex items-center gap-2 mb-1">
                <Calendar
                  className={
                    isLicensed
                      ? "h-5 w-5 text-emerald-400"
                      : "h-5 w-5 text-primary"
                  }
                />
                <h2 className="text-lg sm:text-xl font-bold">
                  What Happens After You&apos;re Licensed
                </h2>
              </div>
              <p className="text-sm text-muted-foreground">
                {isLicensed
                  ? "You're cleared. Watch your onboarding video, then start contracting the same day."
                  : "Preview of the activation path once your license is issued."}
              </p>
            </div>
            {isLicensed ? (
              <Badge
                variant="outline"
                className="border-emerald-500/40 text-emerald-300 self-start"
              >
                Ready to onboard
              </Badge>
            ) : (
              <Badge
                variant="outline"
                className="border-border/40 text-muted-foreground self-start"
              >
                Preview
              </Badge>
            )}
          </div>

          {/* Timeline — vertical mobile, horizontal desktop */}
          <ol className="flex flex-col md:flex-row md:items-stretch gap-3 mb-6">
            {POST_LICENSE_STEPS.map((step, i) => (
              <li
                key={step.title}
                className="flex-1 rounded-md border border-border/40 bg-muted/10 p-3 flex md:flex-col items-start gap-3 md:gap-2"
              >
                <span className="h-7 w-7 rounded-full bg-primary/15 flex items-center justify-center text-[13px] font-bold text-primary shrink-0">
                  {i + 1}
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-semibold">{step.title}</p>
                  <p className="text-[13px] text-muted-foreground">{step.detail}</p>
                </div>
              </li>
            ))}
            <li className="flex-1 rounded-md border-2 border-primary/40 bg-primary/5 p-3 flex md:flex-col items-start gap-3 md:gap-2">
              <span className="h-7 w-7 rounded-full bg-primary flex items-center justify-center text-[13px] font-bold text-primary-foreground shrink-0">
                5
              </span>
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold">Watch Onboarding Video</p>
                <p className="text-[13px] text-muted-foreground">
                  Play it to the end
                </p>
              </div>
            </li>
          </ol>

          <GradientButton asChild className="w-full h-12 sm:h-14 text-sm sm:text-base" size="lg">
            <a href={onboardingCallUrl} target="_blank" rel="noopener noreferrer">
              <Calendar className="h-4 w-4 sm:h-5 sm:w-5 mr-2" />
              Watch Your Onboarding Video
              <ArrowRight className="h-4 w-4 ml-auto" />
            </a>
          </GradientButton>
        </GlassCard>

        {/* Full training resources — kept from prior page so existing deep
            links and recorded training notes still land somewhere. */}
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: 0.2 }}
          className="mt-6"
        >
          <Link to="/resources/licensing" className="block group">
            <GlassCard className="p-5 border border-primary/20 hover:border-primary/50 transition-colors">
              <div className="flex items-center gap-4">
                <div className="w-11 h-11 rounded-lg bg-primary/15 flex items-center justify-center shrink-0">
                  <BookOpen className="h-5 w-5 text-primary" />
                </div>
                <div className="flex-1 min-w-0">
                  <h3 className="font-bold text-sm mb-0.5">
                    Full training resources
                  </h3>
                  <p className="text-[13px] text-muted-foreground">
                    Scripts, playbooks, PDFs, and recorded closes from the Galaxy
                    training team.
                  </p>
                </div>
                <ArrowRight className="h-4 w-4 text-primary group-hover:translate-x-1 transition-transform shrink-0" />
              </div>
            </GlassCard>
          </Link>
        </motion.div>

        <p className="text-center text-[13px] italic text-muted-foreground mt-8">
          Hold the Standard. Average is the disease.
        </p>
      </motion.div>
    </main>
  );
}
