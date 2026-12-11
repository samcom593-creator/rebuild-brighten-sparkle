// TrainingJourney: the Training Center's front page (MP-TRAINING-CENTER.2, 2026-11-23).
//
// Sam: the tab "looks a little bit overwhelming. It should be easily used. Something that agents are having to go
// through." So the first screen is four steps in order with one obvious next action, not six module cards and a
// course grid. Field Course, then the top calls, then the objections, then practice. The module-by-module list is
// still here, folded under step one for the agent who wants it.
import { useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, Check, ChevronDown, FileText, GraduationCap, Headphones, MessageCircleQuestion, Mic, Phone, Star, TrendingUp } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useTrainingIdentity } from "@/hooks/useTrainingIdentity";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { Progress } from "@/components/ui/progress";
import { TrainingPathPanel } from "@/components/training/TrainingPathPanel";
import { resolveBrand } from "@/config/brand";
import { TRAINING_ROUTES } from "@/lib/trainingRoutes";
import { cn } from "@/lib/utils";
import { contactLinkProps, phoneHref } from "@/lib/phone";
import { OBJECTION_TYPES_GOAL, START_CALL_COUNT, useTrainingProgress } from "@/components/training/useTrainingProgress";

const HELP_PHONE = "+19788047212";
const OFFICIAL_SCRIPT = "https://docs.google.com/document/d/1OeDu_6TABfIJtVHrn1TrJUjWGzgehYttoMj7ttSebxI/edit?tab=t.0#heading=h.u8s4qkrx1od7";

interface Step {
  key: string;
  title: string;
  blurb: string;
  icon: typeof Star;
  done: boolean;
  status: string;
  cta: string;
  go: () => void;
  href?: string;
}

function useFieldCourse() {
  // Share canonical identity and progress with the detailed path and course player.
  const agentQ = useTrainingIdentity();
  const agentId = agentQ.agentId;
  const modulesQ = useQuery({
    queryKey: ["training-path-modules"],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("onboarding_modules").select("id, order_index, title, description, pass_threshold").eq("is_active", true).order("order_index");
      if (error) throw error;
      return data ?? [];
    },
  });
  const progressQ = useQuery({
    queryKey: ["training-path-progress", agentId],
    enabled: !!agentId,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.from("onboarding_progress").select("module_id, passed, video_watched_percent, score, completed_at, started_at").eq("agent_id", agentId!);
      if (error) throw error;
      return data ?? [];
    },
  });
  const total = modulesQ.data?.length ?? 0;
  const passedIds = new Set((progressQ.data ?? []).filter((p) => p.passed === true).map((p) => p.module_id));
  const passed = (modulesQ.data ?? []).filter((m) => passedIds.has(m.id)).length;
  const ready = agentQ.identity?.status === "resolved" && modulesQ.isSuccess && progressQ.isSuccess;
  return { total, passed, ready,
    loading: agentQ.isLoading || modulesQ.isLoading || (!!agentId && progressQ.isLoading),
  };
}

function usePassedPracticeCount() {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["training-center-passed-practice", user?.id],
    enabled: !!user?.id,
    staleTime: 60_000,
    queryFn: async () => {
      const { count, error } = await supabase.from("call_lab_sessions")
        .select("id", { count: "exact", head: true })
        .eq("user_id", user!.id)
        .eq("provider", "composed")
        .eq("status", "complete")
        .eq("scorecard->>passState", "pass");
      if (error) throw error;
      if (count === null) throw new Error("Practice result count unavailable.");
      return count;
    },
  });
}

export function TrainingJourney({ onOpenTab, callsAvailable }: { onOpenTab: (tab: string) => void; callsAvailable: number | null }) {
  const course = useFieldCourse();
  const practice = usePassedPracticeCount();
  const { heardCalls, heardObjections } = useTrainingProgress();
  const [showModules, setShowModules] = useState(false);
  const brand = resolveBrand().shortName;

  const callGoal = callsAvailable == null ? START_CALL_COUNT : Math.min(START_CALL_COUNT, callsAvailable);
  const callsHeard = Math.min(heardCalls.size, callGoal);
  const objectionsHeard = Math.min(heardObjections.size, OBJECTION_TYPES_GOAL);
  const passed = practice.data ?? 0;

  const steps: Step[] = [
    {
      key: "course",
      title: "Field Course",
      blurb: "The script, the dialer and the close, one lesson at a time.",
      icon: GraduationCap,
      done: course.ready && course.total > 0 && course.passed >= course.total,
      status: !course.ready ? course.loading ? "Checking progress…" : "Progress unavailable — open your path" : course.total > 0 ? `${course.passed} of ${course.total} lessons passed` : "Your lessons",
      cta: !course.ready ? "Open path" : course.total > 0 && course.passed >= course.total ? "Review" : course.passed > 0 ? "Continue" : "Start",
      go: () => {
        setShowModules(true);
        const behavior = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
        requestAnimationFrame(() => document.getElementById("training-course-modules")?.scrollIntoView({ behavior, block: "start" }));
      },
    },
    {
      key: "calls",
      title: "Top calls",
      blurb: "Hear how the best agents on the team open, handle pushback and close.",
      icon: Star,
      done: callGoal > 0 && callsHeard >= callGoal,
      status: callGoal > 0 ? `${callsHeard} of ${callGoal} heard` : "Calls are being prepared",
      cta: callsHeard > 0 && callsHeard < callGoal ? "Keep listening" : "Listen",
      go: () => onOpenTab("calls"),
    },
    {
      key: "objections",
      title: "Objections",
      blurb: "Pick what the client said. Read what worked. Hear the moment.",
      icon: MessageCircleQuestion,
      done: objectionsHeard >= OBJECTION_TYPES_GOAL,
      status: `${objectionsHeard} of ${OBJECTION_TYPES_GOAL} objection types heard`,
      cta: "Open",
      go: () => onOpenTab("objections"),
    },
    {
      key: "practice",
      title: "Practice a call",
      blurb: "Run the script out loud against a live roleplay before you dial.",
      icon: Mic,
      done: practice.isSuccess && passed > 0,
      status: practice.isPending ? "Checking practice…" : practice.isError ? "Practice history unavailable" : passed > 0 ? `${passed} practice call${passed === 1 ? "" : "s"} passed` : "Pass a scored Call Lab run to complete this step.",
      cta: "Practice",
      go: () => undefined,
      href: "/dashboard/call-lab",
    },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const next = steps.find((s) => !s.done) ?? null;
  const pct = Math.round((doneCount / steps.length) * 100);

  return (
    <div className="space-y-8">
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)] lg:gap-8">
        <section aria-labelledby="training-next-step" data-complete={!next} className="rounded-xl border border-warning/30 bg-warning/5 p-5 sm:p-6 lg:sticky lg:top-3">
          <p className={cn("text-sm font-semibold", next ? "text-warning" : "text-success")}>{next ? "Next up" : "All four steps done"}</p>
          <h2 id="training-next-step" className="mt-2 text-3xl font-bold tracking-tight sm:text-4xl">
            {next ? next.title : "Training sequence complete"}
          </h2>
          <p className="mt-2 text-base leading-relaxed text-muted-foreground">{next ? next.blurb : "Review your practice feedback with your manager before field calls."}</p>
          {next && <div className="mt-5"><StepAction step={next} size="lg" /></div>}
          <div className="mt-5 flex items-center gap-3 border-t border-border pt-4">
            <Progress value={pct} className="h-2 flex-1 [&>div]:bg-success" aria-label="Training steps complete" />
            <span className="shrink-0 text-sm font-medium tabular-nums text-muted-foreground">{doneCount} of {steps.length} steps</span>
          </div>
        </section>

        <ol aria-label="Training sequence" className="space-y-0.5 rounded-xl border border-border bg-card p-3 sm:p-4">
          {steps.map((step, index) => {
            const isNext = next?.key === step.key;
            const Icon = step.icon;
            return (
              <li key={step.key} data-complete={step.done} aria-current={isNext ? "step" : undefined}
                className={cn("relative grid grid-cols-[2.25rem_minmax(0,1fr)] items-start gap-3 rounded-lg px-2 py-3 sm:px-3", isNext && "bg-warning/5")}>
                {index < steps.length - 1 && <span aria-hidden className="absolute bottom-0 left-[26px] top-12 w-px bg-border sm:left-[30px]" />}
                <span className={cn(
                  "training-step-number flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-sm font-bold",
                  step.done ? "bg-success/15 text-success" : isNext ? "bg-warning/20 text-warning" : "bg-muted text-muted-foreground",
                )}>
                  {step.done ? <Check className="h-4 w-4" aria-hidden /> : index + 1}
                </span>
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-2">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2 font-semibold leading-tight">
                      <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden /> {step.title}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">{step.status}</p>
                  </div>
                  {!isNext && <StepAction step={step} quiet />}
                </div>
              </li>
            );
          })}
        </ol>
      </div>

      <section id="training-course-modules" className="scroll-mt-24 space-y-3">
        <button
          type="button"
          onClick={() => setShowModules((v) => !v)}
          aria-expanded={showModules}
          className="flex w-full items-center justify-between rounded-md border border-border px-4 py-3 text-left text-sm font-semibold hover:bg-muted/40"
        >
          <span>Field Course lessons</span>
          <ChevronDown className={cn("h-4 w-4 text-muted-foreground transition-transform", showModules && "rotate-180")} />
        </button>
        {showModules && (
          <div className="space-y-3">
            <TrainingPathPanel />
            <Button asChild variant="outline" size="sm" className="gap-2">
              <Link to={TRAINING_ROUTES.fieldCourse}>
                Open the Field Course
                <ArrowRight className="h-4 w-4" />
              </Link>
            </Button>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <h2 className="text-sm font-bold uppercase tracking-wide text-muted-foreground">Keep these open</h2>
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <ResourceTile icon={<FileText className="h-4 w-4" />} title={`Official ${brand} script`} sub="The words, start to close" href={OFFICIAL_SCRIPT} external />
          <ResourceTile icon={<FileText className="h-4 w-4" />} title="Scripts & guides" sub="Playbook, scripts, PDFs" onClick={() => onOpenTab("library")} />
          <ResourceTile icon={<Headphones className="h-4 w-4" />} title="Recordings" sub="Full calls from top closers" onClick={() => onOpenTab("recordings")} />
          <ResourceTile icon={<TrendingUp className="h-4 w-4" />} title="Annuities" sub="The annuity training" to={TRAINING_ROUTES.annuities} />
          {/* Onboarding help moved here from the old "Practice toolkit" block: a stuck agent needs a person, not a page. */}
          <a href={phoneHref(HELP_PHONE) ?? `tel:${HELP_PHONE}`} {...contactLinkProps(phoneHref(HELP_PHONE))} className="col-span-2 block h-full lg:col-span-1">
            <GlassCard className="flex h-full flex-col gap-1 border-primary/30 p-4 hover:border-primary">
              <span className="flex items-center gap-2 text-sm font-semibold"><Phone className="h-4 w-4 text-primary" />Stuck? Ask Aisha</span>
              <span className="text-xs text-muted-foreground">Call or text 978-804-7212</span>
            </GlassCard>
          </a>
        </div>
      </section>
    </div>
  );
}

function StepAction({ step, quiet = false, size = "sm" }: { step: Step; quiet?: boolean; size?: "sm" | "lg" }) {
  const body = (
    <>
      {step.cta}
      <ArrowRight className="h-4 w-4" />
    </>
  );
  if (step.href) {
    return (
      <Button asChild size={size} variant={quiet ? "outline" : "default"} className="min-h-11 gap-2">
        <Link to={step.href}>{body}</Link>
      </Button>
    );
  }
  return (
    <Button type="button" size={size} variant={quiet ? "outline" : "default"} className="min-h-11 gap-2" onClick={step.go}>
      {body}
    </Button>
  );
}

function ResourceTile({ icon, title, sub, href, to, onClick, external }: { icon: ReactNode; title: string; sub: string; href?: string; to?: string; onClick?: () => void; external?: boolean }) {
  const inner = (
    <GlassCard className="flex h-full flex-col gap-1 p-4 text-left hover:border-primary/40">
      <span className="flex items-center gap-2 text-sm font-semibold"><span className="text-primary">{icon}</span>{title}</span>
      <span className="text-xs text-muted-foreground">{sub}</span>
    </GlassCard>
  );
  if (href) return <a href={href} target={external ? "_blank" : undefined} rel={external ? "noopener noreferrer" : undefined} className="block h-full">{inner}</a>;
  if (to) return <Link to={to} className="block h-full">{inner}</Link>;
  return <button type="button" onClick={onClick} className="block h-full w-full">{inner}</button>;
}

export default TrainingJourney;
