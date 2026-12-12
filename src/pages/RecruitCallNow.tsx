import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarCheck,
  ChevronRight,
  Clock,
  Loader2,
  MessageSquare,
  PhoneCall,
  PhoneMissed,
  PhoneOff,
  SkipForward,
  ThumbsDown,
  ThumbsUp,
  Trophy,
  UserPlus,
  Users,
  Voicemail,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { AccessDeniedPanel } from "@/components/AccessDeniedPanel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { SoundToggle } from "@/components/ui/delight/SoundToggle";
import { RecruitingWorkspaceNav } from "@/components/recruiting/RecruitingWorkspaceNav";
import { GoalBar, ScoreTiles, TapButton, UpNext } from "@/components/recruiting/callNowParts";
import { TeamCallLane } from "@/components/recruiting/TeamCallLane";
import { useTeamCallNow } from "@/components/recruiting/useTeamCallNow";
import { SELLING_AGENT_GOAL } from "@/lib/teamCallNow";
import { useRecruitingWorklist, useWorklistMutations } from "@/components/pipeline/worklist/useRecruitingWorklist";
import { celebrate, type CelebrationKind } from "@/lib/celebrate";
import { playSoundEffect } from "@/hooks/useSoundEffects";
import { contactLinkProps, formatPhoneDisplay, phoneHref, smsHref } from "@/lib/phone";
import { describeSaveError, fullName, phoenixDayBounds, type WorklistRow } from "@/lib/recruitingQueues";
import { personHref } from "@/lib/recruitSlaQueue";
import { errorMessage } from "@/lib/queryState";
import { cn } from "@/lib/utils";
import {
  DAILY_MARK_TARGET,
  MONTHLY_AGENT_GOAL,
  STREAK_STORAGE_KEY,
  TAP_DEFINITIONS,
  TIER_LABEL,
  appliedAgo,
  breakStreak,
  buildCallQueue,
  bumpStreak,
  callNowCounts,
  isStreakMilestone,
  localClock,
  openerFor,
  planForTap,
  quickTimes,
  readStreak,
  speedToLeadLine,
  tapDefinition,
  type CallTap,
  type SpeedToLead,
  type StreakState,
} from "@/lib/recruitCallNow";
import "./recruit-call-now.css";

/**
 * /dashboard/recruiting/call-now (2026-12-09). One recruit, one big Call button, one tap
 * to mark how it went, then the next person. Licensed first. The order, the counts and
 * what each tap records live in src/lib/recruitCallNow.ts; every save goes through
 * record_recruiting_outcome(), the same write the call list uses.
 */

const TAP_ICON: Record<CallTap, LucideIcon> = {
  interested: ThumbsUp,
  booked: CalendarCheck,
  no_answer: PhoneMissed,
  voicemail: Voicemail,
  callback: Clock,
  not_interested: ThumbsDown,
  wrong_number: PhoneOff,
  do_not_contact: AlertTriangle,
};

const WIN_TAPS: ReadonlySet<CallTap> = new Set(["interested", "booked"]);

function cheerFor(tap: CallTap, streak: number): CelebrationKind | null {
  if (tap === "do_not_contact") return null;
  if (tap === "booked") return "win";
  if (tap === "interested") return "booked";
  return isStreakMilestone(streak) ? "booked" : "save";
}

interface PersonExtras {
  city: string | null;
  motivation: string | null;
  years_experience: string | number | null;
  previous_company: string | null;
  availability: string | null;
  licensed_states: string[] | string | null;
}

/** What they told us on the form, for something real to say on the call. */
function usePersonExtras(id: string | null) {
  return useQuery({
    queryKey: ["recruit-call-now", "extras", id],
    enabled: Boolean(id),
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<PersonExtras | null> => {
      const { data, error } = await supabase
        .from("applications")
        .select("city, motivation, years_experience, previous_company, availability, licensed_states")
        .eq("id", id as string)
        .maybeSingle();
      if (error) throw error;
      return (data as unknown as PersonExtras | null) ?? null;
    },
  });
}

/** New agent records since the first of the month (Phoenix), and how many are licensed. */
function useMonthlyAgents(enabled: boolean) {
  return useQuery({
    queryKey: ["recruit-call-now", "monthly-agents"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<{ total: number; licensed: number } | null> => {
      const phoenixNow = new Date(phoenixDayBounds(new Date()).start);
      const shifted = new Date(phoenixNow.getTime() - 7 * 60 * 60 * 1000);
      const monthStart = new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), 1, 7, 0, 0)).toISOString();
      const count = async (licensedOnly: boolean) => {
        let q = supabase.from("agents").select("id", { count: "exact", head: true }).gte("created_at", monthStart);
        if (licensedOnly) q = q.eq("license_status", "licensed");
        const { count: n, error } = await q;
        return error ? null : n ?? 0;
      };
      const [total, licensed] = await Promise.all([count(false), count(true)]);
      if (total === null || licensed === null) return null;
      return { total, licensed };
    },
  });
}

/** Owner only: how fast applicants from the last 7 days got a first human contact. */
function SpeedToLeadLine() {
  const speed = useQuery({
    queryKey: ["recruit-call-now", "speed-to-lead", 7],
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<SpeedToLead | null> => {
      const { data, error } = await supabase.rpc("owner_speed_to_lead", { p_days: 7 }).abortSignal(signal);
      if (error) throw error;
      return (data as unknown as SpeedToLead | null) ?? null;
    },
  });
  const line = speedToLeadLine(speed.data);
  if (!line) return null;
  return (
    <span className="block text-sm text-muted-foreground">
      <span className="font-semibold text-foreground">Speed to lead, last 7 days:</span> {line}
    </span>
  );
}

function loadStreak(): StreakState {
  try {
    return readStreak(window.localStorage.getItem(STREAK_STORAGE_KEY), new Date());
  } catch (error) {
    // empty-catch-allow: private browsing has no storage; the streak simply lives in memory
    void error;
    return readStreak(null, new Date());
  }
}

function saveStreak(state: StreakState) {
  try {
    window.localStorage.setItem(STREAK_STORAGE_KEY, JSON.stringify(state));
  } catch (error) {
    // empty-catch-allow: same as loadStreak
    void error;
  }
}

function licenceChip(row: WorklistRow) {
  if (row.license_status === "licensed") return { label: "Licensed", className: "border-success/50 bg-success/15 text-success" };
  if (row.license_status === "pending") return { label: "Licence pending", className: "border-primary/50 bg-primary/15 text-primary" };
  return { label: "Unlicensed", className: "border-border text-foreground" };
}

export default function RecruitCallNow() {
  const { user, isAdmin, isManager, isVaManager, isVa, isRecruiter, isLoading: authLoading, profile } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  // Applicants are for the owner and recruiting staff, as they always were. A team lead with no
  // staff role gets the My agents lane on its own; anyone else is told who the screen is for.
  const staff = Boolean(isAdmin || isManager || isVaManager || isVa || isRecruiter);
  const worklist = useRecruitingWorklist(Boolean(user?.id) && staff);
  // The owner's lane holds every agent. Anyone else is asked once whether they lead a team:
  // a team lead gets the same lane limited to their own downline, everyone else gets no lane.
  const team = useTeamCallNow(user?.id, Boolean(user?.id) && !authLoading, isAdmin ? "owner" : "team");
  const canTeam = Boolean(isAdmin) || team.lead;
  const lane: "applicants" | "team" = !staff || (canTeam && searchParams.get("lane") === "team") ? "team" : "applicants";
  const callerName = isAdmin ? "Sam" : profile?.full_name?.trim().split(/\s+/)[0] || "your team lead";
  // The owner's bar is agents selling; anyone else, or the owner if that read fails, gets new agents this month.
  const monthly = useMonthlyAgents(Boolean(user?.id) && staff && (!isAdmin || Boolean(team.error)));

  const [streak, setStreak] = useState<StreakState>(loadStreak);
  const streakRef = useRef(streak);
  const bump = useCallback(() => {
    const next = bumpStreak(streakRef.current, new Date());
    streakRef.current = next;
    setStreak(next);
    saveStreak(next);
    return next;
  }, []);
  const breakIt = useCallback(() => {
    const next = breakStreak(streakRef.current, new Date());
    streakRef.current = next;
    setStreak(next);
    saveStreak(next);
  }, []);

  // A tick a minute keeps "their time", calling hours and due follow-ups honest while the page sits open.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const now = useMemo(() => new Date(clock), [clock]);

  const rows = worklist.data?.rows;
  const applicantsWaiting = useMemo(() => (rows ? buildCallQueue(rows, now).length : null), [rows, now]);

  const pickLane = (next: "applicants" | "team") => {
    const params = new URLSearchParams(searchParams);
    if (next === "team") params.set("lane", "team");
    else params.delete("lane");
    params.delete("person");
    setSearchParams(params, { replace: true });
  };

  const goal = isAdmin && team.counts
    ? <GoalBar label="Agents selling" value={team.counts.selling} target={SELLING_AGENT_GOAL} detail="a posted deal in the last 30 days" />
    : monthly.data
      ? <GoalBar label="New agents this month" value={monthly.data.total} target={MONTHLY_AGENT_GOAL} detail={`${monthly.data.licensed} licensed`} />
      : null;

  if (!staff && !canTeam) {
    // The team question is still out: say nothing yet, so a team lead never sees a refusal flash.
    if (authLoading || team.loading) {
      return <span role="status" className="block px-4 py-10 text-sm text-muted-foreground">Loading your team…</span>;
    }
    if (team.error) {
      return (
        <div role="alert" className="space-y-3 px-4 py-10">
          <span className="block text-sm text-foreground">Your team did not load. Nothing was changed.</span>
          <Button type="button" variant="outline" className="h-11" onClick={team.refetch}>Try again</Button>
        </div>
      );
    }
    return <AccessDeniedPanel pathname={location.pathname} requirement="a recruiting or team lead account" homeHref="/dashboard" />;
  }

  return (
    <div className="page-enter call-now w-full space-y-4 pb-24">
      {staff && <RecruitingWorkspaceNav />}

      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <PhoneCall className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
            Call now
          </h1>
          <span className="block text-sm text-muted-foreground">{staff ? "Licensed first. One tap marks the call." : "Your agents who are not selling yet. One tap marks the call."}</span>
        </div>
        <SoundToggle />
      </header>

      {staff && canTeam && (
        <div role="group" aria-label="Who to call" className="grid grid-cols-2 gap-2">
          {([
            { key: "applicants", label: "Applicants", detail: "Applied", icon: UserPlus, count: applicantsWaiting },
            { key: "team", label: "My agents", detail: "Not selling yet", icon: Users, count: team.ready ? team.queue.length : null },
          ] as const).map((option) => (
            <button
              key={option.key}
              type="button"
              aria-pressed={lane === option.key}
              onClick={() => pickLane(option.key)}
              className={cn(
                "call-now-tap flex min-h-[3.5rem] items-center gap-3 rounded-xl border px-3 py-2 text-left",
                lane === option.key ? "border-primary bg-accent text-foreground" : "border-border bg-card text-foreground",
              )}
            >
              <option.icon className={cn("h-5 w-5 shrink-0", lane === option.key ? "text-primary" : "text-muted-foreground")} aria-hidden="true" />
              <span className="min-w-0 flex-1">
                <span className="block text-base font-bold leading-tight">{option.label}</span>
                <span className="block truncate text-xs text-muted-foreground">{option.detail}</span>
              </span>
              <span className="text-xl font-extrabold tabular-nums">{option.count === null ? "…" : option.count.toLocaleString()}</span>
            </button>
          ))}
        </div>
      )}

      {lane === "team" ? (
        <TeamCallLane team={team} callerName={callerName} streak={streak} bumpStreak={bump} breakStreak={breakIt} now={now} />
      ) : (
        <ApplicantLane
          userId={user?.id}
          worklist={worklist}
          pinnedId={searchParams.get("person")}
          now={now}
          streak={streak}
          bumpStreak={bump}
          breakStreak={breakIt}
          goal={<>{goal}{isAdmin && <SpeedToLeadLine />}</>}
        />
      )}
    </div>
  );
}

function ApplicantLane({
  userId, worklist, pinnedId, now, streak, bumpStreak: bump, breakStreak: breakIt, goal,
}: {
  userId: string | undefined;
  worklist: ReturnType<typeof useRecruitingWorklist>;
  pinnedId: string | null;
  now: Date;
  streak: StreakState;
  bumpStreak: () => StreakState;
  breakStreak: () => void;
  goal: React.ReactNode;
}) {
  const { recordOutcome } = useWorklistMutations();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [calledId, setCalledId] = useState<string | null>(null);
  const [timeTap, setTimeTap] = useState<CallTap | null>(null);
  const [customTime, setCustomTime] = useState("");
  const [confirmTap, setConfirmTap] = useState<CallTap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastMarked, setLastMarked] = useState<{ id: string; name: string; label: string } | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const rows = worklist.data?.rows;
  const queue = useMemo(
    () => (rows ? buildCallQueue(rows, now, { pinnedId, skipped }) : []),
    [rows, now, pinnedId, skipped],
  );
  const counts = useMemo(() => (rows ? callNowCounts(rows, now) : null), [rows, now]);

  // The card stays on one person through a call even if the list reorders behind it.
  const current = useMemo(() => queue.find((q) => q.row.id === currentId) ?? queue[0] ?? null, [queue, currentId]);
  const upNext = useMemo(
    () => queue.filter((q) => q.row.id !== current?.row.id).slice(0, 3)
      .map((q) => ({ id: q.row.id, name: fullName(q.row), why: TIER_LABEL[q.tier] })),
    [queue, current],
  );
  const extras = usePersonExtras(current?.row.id ?? null);

  const resetCard = useCallback(() => {
    setTimeTap(null);
    setCustomTime("");
    setConfirmTap(null);
    setError(null);
    setCalledId(null);
  }, []);

  const advanceFrom = useCallback((id: string) => {
    const next = queue.find((q) => q.row.id !== id);
    setCurrentId(next?.row.id ?? null);
    resetCard();
  }, [queue, resetCard]);

  const save = async (tap: CallTap, when: Date | null, control: Element | null) => {
    if (!current || recordOutcome.isPending) return;
    const row = current.row;
    const plan = planForTap(tap, row, new Date(), when);
    if (!plan) {
      setTimeTap(tap);
      return;
    }
    setError(null);
    try {
      await recordOutcome.mutateAsync({
        applicationId: row.id,
        outcome: plan.outcome,
        channel: plan.channel,
        notes: plan.notes,
        nextAction: plan.nextAction,
        nextActionDueAt: plan.nextActionDueAt,
        waitingReason: plan.waitingReason,
        nextReviewAt: plan.nextReviewAt,
        ownerUserId: null,
        expectedLastOutcomeAt: row.last_contact_outcome_at,
        sourceSurface: "call_now",
      });
      const nextStreak = bump();
      const kind = cheerFor(tap, nextStreak.streak);
      if (kind) void celebrate(kind, control ?? cardRef.current);
      setLastMarked({ id: row.id, name: fullName(row), label: tapDefinition(tap).label });
      advanceFrom(row.id);
    } catch (e) {
      const described = describeSaveError(e instanceof Error ? e.message : String(e));
      setError(described.text);
      if (described.kind === "conflict") void worklist.refetch();
    }
  };

  const onTap = (tap: CallTap, control: Element | null) => {
    const def = tapDefinition(tap);
    setError(null);
    if (def.needsTime) {
      setConfirmTap(null);
      setTimeTap(timeTap === tap ? null : tap);
      return;
    }
    if (def.confirm && confirmTap !== tap) {
      setTimeTap(null);
      setConfirmTap(tap);
      return;
    }
    void save(tap, null, control);
  };

  const skip = () => {
    if (!current) return;
    const id = current.row.id;
    setSkipped((prev) => new Set(prev).add(id));
    breakIt();
    playSoundEffect("whoosh");
    advanceFrom(id);
  };

  const saveCustomTime = (control: Element | null) => {
    if (!timeTap || !customTime) return;
    const at = new Date(customTime);
    if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) {
      setError("Pick a time in the future.");
      return;
    }
    void save(timeTap, at, control);
  };

  const loading = !userId || worklist.isLoading;
  const saving = recordOutcome.isPending;
  const backendReady = worklist.data?.backendReady ?? true;

  return (
    <>
      <ScoreTiles
        toDo={{ label: "To mark", value: counts ? counts.unmarked : null, hint: "Take this to zero" }}
        licensed={{ label: "Licensed", value: counts ? counts.unmarkedLicensed : null, hint: "Waiting on a call" }}
        today={{
          value: counts ? counts.markedToday : null,
          target: DAILY_MARK_TARGET,
          hint: counts ? `${counts.reachedToday} reached · ${counts.bookedToday} booked` : "Loading",
        }}
        streak={streak}
        summary={counts ? `${counts.reachedToday} reached · ${counts.bookedToday} booked today. Best run ${streak.best}.` : "Loading"}
      />
      {goal}

      {lastMarked && (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground" role="status">
          <BadgeCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <span>
            <span className="font-semibold text-foreground">{lastMarked.name}</span> marked {lastMarked.label}.
          </span>
          <Link to={personHref(lastMarked.id)} className="font-medium text-primary underline-offset-4 hover:underline">
            Change it
          </Link>
        </span>
      )}

      {worklist.error ? (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/50 bg-card p-4 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <div className="space-y-2">
            <span className="block">Could not load the call list: {errorMessage(worklist.error)}</span>
            <Button size="sm" variant="outline" className="h-11" onClick={() => void worklist.refetch()}>Try again</Button>
          </div>
        </div>
      ) : loading ? (
        <Skeleton className="h-96 w-full rounded-2xl" />
      ) : !current ? (
        <div className="rounded-2xl border border-success/40 bg-card p-8 text-center">
          <Trophy className="mx-auto h-10 w-10 text-success" aria-hidden="true" />
          <h2 className="mt-3 text-xl font-bold">Nobody left to call right now</h2>
          <span className="mt-1 block text-sm text-muted-foreground">
            {counts && counts.unmarkedNoPhone > 0
              ? `${counts.unmarkedNoPhone} unmarked people have no working phone number. They are on the call list to email.`
              : "Everyone with a working number is marked. New applicants show up here the moment they apply."}
          </span>
          <Button asChild variant="outline" className="mt-4 h-11">
            <Link to="/dashboard/recruiting">Open the call list</Link>
          </Button>
        </div>
      ) : (
        <CallCard
          key={current.row.id}
          cardRef={cardRef}
          row={current.row}
          tierLabel={TIER_LABEL[current.tier]}
          inWindow={current.inWindow}
          now={now}
          extras={extras.data ?? null}
          called={calledId === current.row.id}
          onCalled={() => { setCalledId(current.row.id); playSoundEffect("tick"); }}
          saving={saving}
          backendReady={backendReady}
          timeTap={timeTap}
          confirmTap={confirmTap}
          customTime={customTime}
          onCustomTime={setCustomTime}
          onTap={onTap}
          onPickTime={(at, control) => { if (timeTap) void save(timeTap, at, control); }}
          onSaveCustomTime={saveCustomTime}
          onSkip={skip}
          error={error}
          remaining={queue.length}
        />
      )}

      <UpNext items={upNext} />
    </>
  );
}

interface CallCardProps {
  cardRef: React.MutableRefObject<HTMLDivElement | null>;
  row: WorklistRow;
  tierLabel: string;
  inWindow: boolean;
  now: Date;
  extras: PersonExtras | null;
  called: boolean;
  onCalled: () => void;
  saving: boolean;
  backendReady: boolean;
  timeTap: CallTap | null;
  confirmTap: CallTap | null;
  customTime: string;
  onCustomTime: (value: string) => void;
  onTap: (tap: CallTap, control: Element | null) => void;
  onPickTime: (at: Date, control: Element | null) => void;
  onSaveCustomTime: (control: Element | null) => void;
  onSkip: () => void;
  error: string | null;
  remaining: number;
}

function CallCard({
  cardRef, row, tierLabel, inWindow, now, extras, called, onCalled, saving, backendReady,
  timeTap, confirmTap, customTime, onCustomTime, onTap, onPickTime, onSaveCustomTime, onSkip, error, remaining,
}: CallCardProps) {
  const name = fullName(row);
  const chip = licenceChip(row);
  const clock = localClock(row, now);
  const callHref = phoneHref(row.phone);
  const opener = openerFor(row);
  const textHref = row.sms_consent_given === false ? null : smsHref(row.phone, opener);
  const facts = [
    extras?.previous_company?.trim() ? `Was with ${extras.previous_company.trim()}` : null,
    extras?.years_experience ? `${extras.years_experience} years in insurance` : null,
    extras?.availability?.trim() ? `Available: ${extras.availability.trim()}` : null,
    Array.isArray(extras?.licensed_states) && extras.licensed_states.length > 0
      ? `Licensed in ${extras.licensed_states.slice(0, 6).join(", ")}`
      : null,
  ].filter((v): v is string => Boolean(v));
  const picks = quickTimes(now);

  return (
    <article
      ref={cardRef}
      aria-label={`Call ${name}`}
      className="call-now-card rounded-2xl border border-primary/50 bg-card p-4 sm:p-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase tracking-wider text-primary">{tierLabel}</p>
        <p className="text-xs tabular-nums text-muted-foreground">{remaining.toLocaleString()} in the queue</p>
      </div>

      <h2 className="mt-2 break-words text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">{name}</h2>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <span className={cn("inline-flex h-8 items-center rounded-full border px-3 font-semibold", chip.className)}>{chip.label}</span>
        {(extras?.city?.trim() || row.state) && (
          <span className="inline-flex h-8 items-center rounded-full border border-border px-3">
            {[extras?.city?.trim(), row.state].filter(Boolean).join(", ")}
          </span>
        )}
        {clock && (
          <span
            className={cn(
              "inline-flex h-8 items-center rounded-full border px-3 tabular-nums",
              inWindow ? "border-border" : "border-primary/60 bg-primary/15 font-semibold text-primary",
            )}
          >
            {clock} their time{inWindow ? "" : " · outside calling hours"}
          </span>
        )}
        <span className="inline-flex h-8 items-center rounded-full border border-border px-3">Applied {appliedAgo(row.created_at, now)}</span>
      </div>

      {row.next_action && row.last_contact_outcome_at && (
        <p className="mt-3 text-sm text-muted-foreground">
          Planned: <span className="font-medium text-foreground">{row.next_action}</span>
        </p>
      )}

      {facts.length > 0 && (
        <ul className="mt-3 space-y-1 text-sm text-foreground">
          {facts.map((fact) => (
            <li key={fact} className="flex items-start gap-2">
              <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
              <span className="min-w-0 break-words">{fact}</span>
            </li>
          ))}
        </ul>
      )}
      {extras?.motivation?.trim() && (
        <p className="mt-3 border-l-2 border-primary pl-3 text-sm italic text-foreground">
          &ldquo;{extras.motivation.trim().slice(0, 260)}&rdquo;
        </p>
      )}

      <p className="mt-4 text-sm text-muted-foreground">
        Open with: <span className="text-foreground">{opener}</span>
      </p>

      <div className="mt-4 flex gap-2">
        {callHref ? (
          <a
            href={callHref}
            {...contactLinkProps(callHref)}
            onClick={onCalled}
            className="call-now-dial inline-flex h-16 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-3 text-lg font-extrabold text-primary-foreground sm:gap-3 sm:px-5 sm:text-xl"
            aria-label={`Call ${name}`}
          >
            <PhoneCall className="h-6 w-6 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">Call {formatPhoneDisplay(row.phone)}</span>
          </a>
        ) : (
          <p className="flex h-16 flex-1 items-center justify-center rounded-xl border border-border text-sm text-muted-foreground">
            No number that can be dialled
          </p>
        )}
        {textHref && (
          <a
            href={textHref}
            {...contactLinkProps(textHref)}
            className="inline-flex h-16 shrink-0 items-center justify-center gap-2 rounded-xl border border-primary/50 px-4 text-base font-semibold text-foreground hover:bg-accent sm:px-5"
            aria-label={`Text ${name}`}
          >
            <MessageSquare className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            Text
          </a>
        )}
      </div>

      <h3 className={cn("mt-5 text-sm font-bold uppercase tracking-wide", called ? "call-now-ask text-primary" : "text-muted-foreground")}>
        How did it go?
      </h3>
      {!backendReady && (
        <p role="alert" className="mt-2 text-sm text-primary">Saving outcomes is not switched on for this workspace yet.</p>
      )}
      <div className="mt-2 grid grid-cols-2 gap-2">
        {TAP_DEFINITIONS.map((def) => {
          const Icon = TAP_ICON[def.tap];
          const win = WIN_TAPS.has(def.tap);
          const armed = confirmTap === def.tap;
          return (
            <TapButton
              key={def.tap}
              icon={<Icon className={cn("h-5 w-5 shrink-0", win ? "text-success" : def.tap === "do_not_contact" ? "text-destructive" : "text-primary")} aria-hidden="true" />}
              label={armed ? "Tap again to confirm" : def.label}
              detail={def.detail}
              tone={win ? "win" : "plain"}
              pressed={timeTap === def.tap || armed}
              disabled={saving || !backendReady}
              onPress={(control) => onTap(def.tap, control)}
            />
          );
        })}
      </div>

      {timeTap && (
        <div className="call-now-times mt-3 rounded-xl border border-primary/40 p-3">
          <p className="text-sm font-semibold">{timeTap === "booked" ? "When is the call?" : "When should you call back?"}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            {picks.map((pick) => (
              <button
                key={pick.label}
                type="button"
                disabled={saving}
                onClick={(event) => onPickTime(pick.at, event.currentTarget)}
                className="call-now-tap inline-flex h-11 items-center rounded-full border border-primary/50 px-4 text-sm font-semibold hover:bg-accent disabled:opacity-50"
              >
                {pick.label}
              </button>
            ))}
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="call-now-custom-time">Another time</label>
            <input
              id="call-now-custom-time"
              type="datetime-local"
              value={customTime}
              onChange={(event) => onCustomTime(event.target.value)}
              className="h-11 min-w-0 flex-1 rounded-md border border-input bg-background px-3 text-sm text-foreground"
            />
            <Button type="button" className="h-11" disabled={saving || !customTime} onClick={(event) => onSaveCustomTime(event.currentTarget)}>
              Save
            </Button>
          </div>
        </div>
      )}

      {error && (
        <p role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-destructive/50 p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <span>{error}</span>
        </p>
      )}

      <div className="mt-4 flex items-center justify-between gap-3">
        <Link to={personHref(row.id)} className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          Full record
        </Link>
        <div className="flex items-center gap-2">
          {saving && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Saving" />}
          <Button type="button" variant="ghost" className="h-11 gap-1.5" disabled={saving} onClick={onSkip}>
            Skip
            <SkipForward className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </article>
  );
}
