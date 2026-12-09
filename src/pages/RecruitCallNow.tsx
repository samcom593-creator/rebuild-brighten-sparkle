import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  BadgeCheck,
  CalendarCheck,
  ChevronRight,
  Clock,
  Flame,
  Loader2,
  MessageSquare,
  PhoneCall,
  PhoneMissed,
  PhoneOff,
  SkipForward,
  ThumbsDown,
  ThumbsUp,
  Trophy,
  Voicemail,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { CountUp } from "@/components/ui/delight/CountUp";
import { SoundToggle } from "@/components/ui/delight/SoundToggle";
import { RecruitingWorkspaceNav } from "@/components/recruiting/RecruitingWorkspaceNav";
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
  tapDefinition,
  type CallTap,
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

function Ring({ value, target }: { value: number; target: number }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const pct = Math.min(1, target > 0 ? value / target : 0);
  return (
    <svg viewBox="0 0 64 64" className="h-16 w-16 shrink-0 -rotate-90" aria-hidden="true">
      <circle cx="32" cy="32" r={r} fill="none" strokeWidth="6" className="stroke-border" />
      <circle
        cx="32" cy="32" r={r} fill="none" strokeWidth="6" strokeLinecap="round"
        className="call-now-ring stroke-success"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - pct)}
      />
    </svg>
  );
}

function licenceChip(row: WorklistRow) {
  if (row.license_status === "licensed") return { label: "Licensed", className: "border-success/50 bg-success/15 text-success" };
  if (row.license_status === "pending") return { label: "Licence pending", className: "border-warning/50 bg-warning/15 text-warning" };
  return { label: "Unlicensed", className: "border-border text-foreground" };
}

export default function RecruitCallNow() {
  const { user } = useAuth();
  const [searchParams] = useSearchParams();
  const pinnedId = searchParams.get("person");
  const worklist = useRecruitingWorklist(Boolean(user?.id));
  const { recordOutcome } = useWorklistMutations();
  const monthly = useMonthlyAgents(Boolean(user?.id));

  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [calledId, setCalledId] = useState<string | null>(null);
  const [timeTap, setTimeTap] = useState<CallTap | null>(null);
  const [customTime, setCustomTime] = useState("");
  const [confirmTap, setConfirmTap] = useState<CallTap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastMarked, setLastMarked] = useState<{ id: string; name: string; label: string } | null>(null);
  const [streak, setStreak] = useState<StreakState>(loadStreak);
  // A tick a minute keeps "their time", calling hours and due follow-ups honest while the page sits open.
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setClock(Date.now()), 60_000);
    return () => window.clearInterval(id);
  }, []);
  const cardRef = useRef<HTMLDivElement | null>(null);

  const rows = worklist.data?.rows;
  const now = useMemo(() => new Date(clock), [clock]);
  const queue = useMemo(
    () => (rows ? buildCallQueue(rows, now, { pinnedId, skipped }) : []),
    [rows, now, pinnedId, skipped],
  );
  const counts = useMemo(() => (rows ? callNowCounts(rows, now) : null), [rows, now]);

  // The card stays on one person through a call even if the list reorders behind it.
  const current = useMemo(() => queue.find((q) => q.row.id === currentId) ?? queue[0] ?? null, [queue, currentId]);
  const upNext = useMemo(() => queue.filter((q) => q.row.id !== current?.row.id).slice(0, 3), [queue, current]);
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
      const nextStreak = bumpStreak(streak, new Date());
      setStreak(nextStreak);
      saveStreak(nextStreak);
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
    const broken = breakStreak(streak, new Date());
    setStreak(broken);
    saveStreak(broken);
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

  const loading = !user?.id || worklist.isLoading;
  const saving = recordOutcome.isPending;
  const backendReady = worklist.data?.backendReady ?? true;

  return (
    <div className="page-enter call-now w-full space-y-4 pb-24">
      <RecruitingWorkspaceNav />

      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="flex items-center gap-2 text-2xl font-bold tracking-tight">
            <PhoneCall className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" />
            Call now
          </h1>
          <p className="text-sm text-muted-foreground">Licensed first. One tap marks the call.</p>
        </div>
        <SoundToggle />
      </header>

      <section aria-label="Scoreboard" className="grid grid-cols-4 gap-2 sm:gap-3">
        <div className="call-now-tile min-w-0 rounded-xl border border-primary/40 bg-card p-2 sm:p-3">
          <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:text-xs">To mark</p>
          <p className="mt-0.5 text-2xl font-extrabold tabular-nums text-foreground sm:text-3xl">
            <CountUp value={counts ? counts.unmarked : null} />
          </p>
          <span className="hidden text-xs text-muted-foreground sm:block">Take this to zero</span>
        </div>
        <div className="call-now-tile min-w-0 rounded-xl border border-success/40 bg-card p-2 sm:p-3">
          <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:text-xs">Licensed</p>
          <p className="mt-0.5 text-2xl font-extrabold tabular-nums text-success sm:text-3xl">
            <CountUp value={counts ? counts.unmarkedLicensed : null} />
          </p>
          <span className="hidden text-xs text-muted-foreground sm:block">Waiting on a call</span>
        </div>
        <div className="call-now-tile flex min-w-0 items-center gap-3 rounded-xl border border-success/40 bg-card p-2 sm:p-3">
          <div className="hidden sm:block">
            <Ring value={counts?.markedToday ?? 0} target={DAILY_MARK_TARGET} />
          </div>
          <div className="min-w-0">
            <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:text-xs">Today</p>
            <p className="mt-0.5 text-2xl font-extrabold tabular-nums text-success sm:text-3xl">
              <CountUp value={counts ? counts.markedToday : null} />
              <span className="text-sm font-semibold text-muted-foreground">/{DAILY_MARK_TARGET}</span>
            </p>
            <span className="hidden text-xs text-muted-foreground sm:block">
              {counts ? `${counts.reachedToday} reached · ${counts.bookedToday} booked` : "Loading"}
            </span>
          </div>
        </div>
        <div className="call-now-tile min-w-0 rounded-xl border border-primary/40 bg-card p-2 sm:p-3">
          <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:text-xs">In a row</p>
          <p className="mt-0.5 flex items-center gap-1 text-2xl font-extrabold tabular-nums text-foreground sm:text-3xl">
            <Flame
              key={streak.streak}
              className={cn("h-5 w-5 shrink-0 sm:h-7 sm:w-7", streak.streak > 0 ? "call-now-flame text-primary" : "text-muted-foreground")}
              aria-hidden="true"
            />
            <CountUp value={streak.streak} />
          </p>
          <span className="hidden text-xs text-muted-foreground sm:block">Best today {streak.best}. A skip resets it.</span>
        </div>
      </section>
      {/* A span, not a p: the workspace clamps small muted paragraphs and would override sm:hidden. */}
      <span className="block text-xs text-muted-foreground sm:hidden">
        {counts ? `${counts.reachedToday} reached · ${counts.bookedToday} booked today. Best run ${streak.best}.` : "Loading"}
      </span>

      {monthly.data && (
        <section aria-label="Goal" className="rounded-xl border border-success/40 bg-card p-3">
          <div className="flex items-baseline justify-between gap-3">
            <p className="flex items-center gap-1.5 text-sm font-semibold">
              <Trophy className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
              New agents this month
            </p>
            <p className="text-sm tabular-nums">
              <span className="text-lg font-extrabold text-success">{monthly.data.total}</span>
              <span className="text-muted-foreground"> of {MONTHLY_AGENT_GOAL} · {monthly.data.licensed} licensed</span>
            </p>
          </div>
          <div
            className="mt-2 h-2.5 overflow-hidden rounded-full bg-muted"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={MONTHLY_AGENT_GOAL}
            aria-valuenow={Math.min(MONTHLY_AGENT_GOAL, monthly.data.total)}
            aria-label="New agents this month"
          >
            <div
              className="call-now-goal h-full rounded-full bg-success"
              style={{ width: `${Math.min(100, (monthly.data.total / MONTHLY_AGENT_GOAL) * 100)}%` }}
            />
          </div>
        </section>
      )}

      {lastMarked && (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground" role="status">
          <BadgeCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <span>
            <span className="font-semibold text-foreground">{lastMarked.name}</span> marked {lastMarked.label}.
          </span>
          <Link to={personHref(lastMarked.id)} className="font-medium text-primary underline-offset-4 hover:underline">
            Change it
          </Link>
        </p>
      )}

      {worklist.error ? (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/50 bg-card p-4 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <div className="space-y-2">
            <p>Could not load the call list: {errorMessage(worklist.error)}</p>
            <Button size="sm" variant="outline" className="h-11" onClick={() => void worklist.refetch()}>Try again</Button>
          </div>
        </div>
      ) : loading ? (
        <Skeleton className="h-96 w-full rounded-2xl" />
      ) : !current ? (
        <div className="rounded-2xl border border-success/40 bg-card p-8 text-center">
          <Trophy className="mx-auto h-10 w-10 text-success" aria-hidden="true" />
          <h2 className="mt-3 text-xl font-bold">Nobody left to call right now</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {counts && counts.unmarkedNoPhone > 0
              ? `${counts.unmarkedNoPhone} unmarked people have no working phone number. They are on the call list to email.`
              : "Everyone with a working number is marked. New applicants show up here the moment they apply."}
          </p>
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

      {upNext.length > 0 && (
        <section aria-label="Up next" className="rounded-xl border border-border bg-card p-3">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Up next</p>
          <ul className="mt-1 divide-y divide-border">
            {upNext.map((item) => (
              <li key={item.row.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                <span className="min-w-0 truncate font-medium">{fullName(item.row)}</span>
                <span className="shrink-0 text-xs text-muted-foreground">{TIER_LABEL[item.tier]}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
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
              inWindow ? "border-border" : "border-warning/60 bg-warning/15 font-semibold text-warning",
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
        <p role="alert" className="mt-2 text-sm text-warning">Saving outcomes is not switched on for this workspace yet.</p>
      )}
      <div className="mt-2 grid grid-cols-2 gap-2">
        {TAP_DEFINITIONS.map((def) => {
          const Icon = TAP_ICON[def.tap];
          const win = WIN_TAPS.has(def.tap);
          const armed = confirmTap === def.tap;
          const open = timeTap === def.tap;
          return (
            <button
              key={def.tap}
              type="button"
              disabled={saving || !backendReady}
              aria-pressed={open || armed}
              onClick={(event) => onTap(def.tap, event.currentTarget)}
              className={cn(
                "call-now-tap flex min-h-[4rem] items-center gap-3 rounded-xl border px-3 py-2 text-left disabled:opacity-50",
                win ? "border-success/60 bg-success/15 text-foreground" : "border-border bg-background text-foreground",
                (open || armed) && "ring-2 ring-primary",
              )}
            >
              <Icon className={cn("h-5 w-5 shrink-0", win ? "text-success" : def.tap === "do_not_contact" ? "text-destructive" : "text-primary")} aria-hidden="true" />
              <span className="min-w-0">
                <span className="block text-base font-bold leading-tight">{armed ? "Tap again to confirm" : def.label}</span>
                <span className="block text-xs text-muted-foreground">{def.detail}</span>
              </span>
            </button>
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
