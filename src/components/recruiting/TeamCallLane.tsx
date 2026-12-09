import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation } from "@tanstack/react-query";
import {
  AlertTriangle,
  BadgeCheck,
  ChevronRight,
  LifeBuoy,
  Loader2,
  MessageSquare,
  PhoneCall,
  PhoneMissed,
  PhoneOff,
  Rocket,
  SkipForward,
  Trophy,
  UserX,
  Voicemail,
  type LucideIcon,
} from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { GoalBar, ScoreTiles, TapButton, UpNext } from "@/components/recruiting/callNowParts";
import { celebrate, type CelebrationKind } from "@/lib/celebrate";
import { playSoundEffect } from "@/hooks/useSoundEffects";
import { contactLinkProps, formatPhoneDisplay, phoneHref, smsHref } from "@/lib/phone";
import { errorMessage } from "@/lib/queryState";
import type { OnboardingAgent } from "@/lib/ownerOnboarding";
import { DAILY_MARK_TARGET, inCallWindow, isStreakMilestone, localClock, type StreakState } from "@/lib/recruitCallNow";
import {
  SELLING_AGENT_GOAL,
  TEAM_TAP_DEFINITIONS,
  TEAM_TIER_LABEL,
  hiredAgo,
  lastCheckInAt,
  lastTouch,
  planForTeamTap,
  teamOpenerFor,
  teamTapDefinition,
  type TeamQueueItem,
  type TeamTap,
} from "@/lib/teamCallNow";
import { cn } from "@/lib/utils";
import type { TeamCallNow } from "./useTeamCallNow";

/**
 * Call now, "My agents" lane (2026-12-09). Owner only: it reads owner_onboarding_dashboard()
 * and records through owner_log_onboarding_contact(), both admin-gated in the database.
 * The rules are in src/lib/teamCallNow.ts.
 */

const TAP_ICON: Record<TeamTap, LucideIcon> = {
  moving: Rocket,
  stuck: LifeBuoy,
  no_answer: PhoneMissed,
  voicemail: Voicemail,
  wrong_number: PhoneOff,
  out: UserX,
};

function cheerFor(tap: TeamTap, streak: number): CelebrationKind | null {
  if (tap === "out" || tap === "wrong_number") return null;
  if (tap === "moving") return "booked";
  return isStreakMilestone(streak) ? "booked" : "save";
}

export function TeamCallLane({
  team, streak, bumpStreak, breakStreak, now,
}: {
  team: TeamCallNow;
  streak: StreakState;
  bumpStreak: () => StreakState;
  breakStreak: () => void;
  now: Date;
}) {
  const [currentId, setCurrentId] = useState<string | null>(null);
  const [lastMarked, setLastMarked] = useState<{ name: string; label: string } | null>(null);
  const { queue, counts } = team;
  const current = useMemo(() => queue.find((q) => q.agent.id === currentId) ?? queue[0] ?? null, [queue, currentId]);
  const upNext = useMemo(
    () => queue.filter((q) => q.agent.id !== current?.agent.id).slice(0, 3)
      .map((q) => ({ id: q.agent.id, name: q.agent.name, why: TEAM_TIER_LABEL[q.tier] })),
    [queue, current],
  );

  const advanceFrom = (id: string) => setCurrentId(queue.find((q) => q.agent.id !== id)?.agent.id ?? null);

  return (
    <>
      <ScoreTiles
        toDo={{ label: "Not selling", value: counts ? counts.stuck - counts.checkedToday : null, hint: "Agents to check in on" }}
        licensed={{ label: "Licensed", value: counts ? counts.stuckLicensed : null, hint: "Licensed and not selling" }}
        today={{ value: counts ? counts.checkedToday : null, target: DAILY_MARK_TARGET, hint: "Check-ins today" }}
        streak={streak}
        summary={counts ? `${counts.checkedToday} check-ins today. Best run ${streak.best}.` : "Loading"}
      />
      {counts && (
        <GoalBar label="Agents selling" value={counts.selling} target={SELLING_AGENT_GOAL} detail="a posted deal in the last 30 days" />
      )}
      {counts && counts.licensedNoLogin > 0 && (
        <span className="block text-sm text-muted-foreground">
          <span className="font-semibold text-foreground">
            {counts.licensedNoLogin} licensed {counts.licensedNoLogin === 1 ? "agent has" : "agents have"} no Galaxy login.
          </span>{" "}
          No steps and no emails reach them. A call does.
        </span>
      )}

      {lastMarked && (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground" role="status">
          <BadgeCheck className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <span><span className="font-semibold text-foreground">{lastMarked.name}</span> logged: {lastMarked.label}.</span>
        </span>
      )}

      {team.error ? (
        <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/50 bg-card p-4 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <div className="space-y-2">
            <span className="block">Could not load your agents: {errorMessage(team.error)}</span>
            <Button size="sm" variant="outline" className="h-11" onClick={team.refetch}>Try again</Button>
          </div>
        </div>
      ) : team.loading || !team.ready ? (
        <Skeleton className="h-96 w-full rounded-2xl" />
      ) : !current ? (
        <div className="rounded-2xl border border-success/40 bg-card p-8 text-center">
          <Trophy className="mx-auto h-10 w-10 text-success" aria-hidden="true" />
          <h2 className="mt-3 text-xl font-bold">Every agent with a number is checked in on</h2>
          <span className="mt-1 block text-sm text-muted-foreground">
            {counts && counts.stuckNoPhone > 0
              ? `${counts.stuckNoPhone} ${counts.stuckNoPhone === 1 ? "agent who is" : "agents who are"} not selling ${counts.stuckNoPhone === 1 ? "has" : "have"} no working phone number on file.`
              : "Nobody is left for today."}
          </span>
          <Button asChild variant="outline" className="mt-4 h-11">
            <Link to="/dashboard/onboarding-master">Open onboarding</Link>
          </Button>
        </div>
      ) : (
        <TeamCard
          key={current.agent.id}
          item={current}
          today={team.today}
          now={now}
          remaining={queue.length}
          noPhone={counts?.stuckNoPhone ?? 0}
          onSaved={(tap, control) => {
            const next = bumpStreak();
            const kind = cheerFor(tap, next.streak);
            if (kind) void celebrate(kind, control);
            setLastMarked({ name: current.agent.name, label: teamTapDefinition(tap).label });
            advanceFrom(current.agent.id);
            team.markDone(current.agent.id);
          }}
          onSkip={() => {
            breakStreak();
            playSoundEffect("whoosh");
            advanceFrom(current.agent.id);
            team.skip(current.agent.id);
          }}
        />
      )}

      <UpNext items={upNext} />
    </>
  );
}

function TeamCard({
  item, today, now, remaining, noPhone, onSaved, onSkip,
}: {
  item: TeamQueueItem;
  today: string;
  now: Date;
  remaining: number;
  noPhone: number;
  onSaved: (tap: TeamTap, control: Element | null) => void;
  onSkip: () => void;
}) {
  const agent: OnboardingAgent = item.agent;
  const [called, setCalled] = useState(false);
  const [note, setNote] = useState("");
  const [confirmTap, setConfirmTap] = useState<TeamTap | null>(null);
  // One id per card: a retry after a dropped connection records the same check-in once.
  const eventId = useRef(crypto.randomUUID());
  const zone = { time_zone: null, state: item.state };
  const clock = localClock(zone, now);
  const inWindow = inCallWindow(zone, now);
  const opener = teamOpenerFor(item);
  const callHref = phoneHref(item.phone);
  const textHref = smsHref(item.phone, opener);
  const under = agent.manager_name?.trim() && agent.manager_name.trim() !== agent.name.trim() ? agent.manager_name.trim() : null;

  const record = useMutation({
    mutationFn: async ({ tap }: { tap: TeamTap; control: Element | null }) => {
      const plan = planForTeamTap(tap, item, note);
      const { error } = await supabase.rpc("owner_log_onboarding_contact", {
        p_event_id: eventId.current, p_agent_id: agent.id, p_note: plan.note, p_channel: plan.channel, p_outcome: plan.outcome,
      });
      if (error) throw error;
    },
    onSuccess: (_data, { tap, control }) => onSaved(tap, control),
  });

  const onTap = (tap: TeamTap, control: Element) => {
    if (record.isPending) return;
    record.reset();
    if (teamTapDefinition(tap).confirm && confirmTap !== tap) {
      setConfirmTap(tap);
      return;
    }
    setConfirmTap(null);
    record.mutate({ tap, control });
  };

  return (
    <article aria-label={`Call ${agent.name}`} className="call-now-card rounded-2xl border border-primary/50 bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-primary">{TEAM_TIER_LABEL[item.tier]}</span>
        <span className="text-xs tabular-nums text-muted-foreground">
          {remaining.toLocaleString()} in the queue{noPhone > 0 ? ` · ${noPhone} more with no number` : ""}
        </span>
      </div>

      <h2 className="mt-2 break-words text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">{agent.name}</h2>

      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
        <span
          className={cn(
            "inline-flex h-8 items-center rounded-full border px-3 font-semibold",
            agent.license === "licensed" ? "border-success/50 bg-success/15 text-success" : "border-border text-foreground",
          )}
        >
          {agent.license === "licensed" ? "Licensed" : "Unlicensed"}
        </span>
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
        <span className="inline-flex h-8 items-center rounded-full border border-border px-3">{hiredAgo(agent, today)}</span>
        <span
          className={cn(
            "inline-flex h-8 items-center rounded-full border px-3",
            lastCheckInAt(agent) ? "border-border" : "border-primary/60 font-semibold text-primary",
          )}
        >
          {lastTouch(agent, today)}
        </span>
        {item.hasLogin === false && (
          <span className="inline-flex h-8 items-center rounded-full border border-primary/60 px-3 font-semibold text-primary">No Galaxy login</span>
        )}
        {under && <span className="inline-flex h-8 items-center rounded-full border border-border px-3">Under {under}</span>}
      </div>

      <div className="mt-4 flex items-start gap-2 rounded-xl border border-primary/40 p-3 text-sm">
        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0 break-words">
          <span className="font-bold">Get done on this call: </span>
          {item.hasLogin === false && (
            <>
              Get their email and <Link to="/admin/invite-links" className="font-semibold text-primary underline-offset-4 hover:underline">send the Galaxy invite</Link>. They have no login, so no steps and no emails reach them. Then:{" "}
            </>
          )}
          {item.ask}
        </span>
      </div>

      <div className="mt-3 text-sm text-muted-foreground">
        Open with: <span className="text-foreground">{opener}</span>
      </div>

      <div className="mt-4 flex gap-2">
        {callHref && (
          <a
            href={callHref}
            {...contactLinkProps(callHref)}
            onClick={() => { setCalled(true); playSoundEffect("tick"); }}
            className="call-now-dial inline-flex h-16 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl bg-primary px-3 text-lg font-extrabold text-primary-foreground sm:gap-3 sm:px-5 sm:text-xl"
            aria-label={`Call ${agent.name}`}
          >
            <PhoneCall className="h-6 w-6 shrink-0" aria-hidden="true" />
            <span className="tabular-nums">Call {formatPhoneDisplay(item.phone)}</span>
          </a>
        )}
        {textHref && (
          <a
            href={textHref}
            {...contactLinkProps(textHref)}
            className="inline-flex h-16 shrink-0 items-center justify-center gap-2 rounded-xl border border-primary/50 px-4 text-base font-semibold text-foreground hover:bg-accent sm:px-5"
            aria-label={`Text ${agent.name}`}
          >
            <MessageSquare className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
            Text
          </a>
        )}
      </div>

      <h3 className={cn("mt-5 text-sm font-bold uppercase tracking-wide", called ? "call-now-ask text-primary" : "text-muted-foreground")}>
        How did it go?
      </h3>
      <label className="sr-only" htmlFor="call-now-team-note">What is going on with them (optional)</label>
      <input
        id="call-now-team-note"
        type="text"
        value={note}
        maxLength={300}
        onChange={(event) => setNote(event.target.value)}
        placeholder="What's going on with them? (optional)"
        className="mt-2 h-11 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground"
      />
      <div className="mt-2 grid grid-cols-2 gap-2">
        {TEAM_TAP_DEFINITIONS.map((def) => {
          const Icon = TAP_ICON[def.tap];
          const win = def.tap === "moving";
          const armed = confirmTap === def.tap;
          return (
            <TapButton
              key={def.tap}
              icon={<Icon className={cn("h-5 w-5 shrink-0", win ? "text-success" : def.tap === "out" ? "text-destructive" : "text-primary")} aria-hidden="true" />}
              label={armed ? "Tap again to confirm" : def.label}
              detail={def.detail}
              tone={win ? "win" : "plain"}
              pressed={armed}
              disabled={record.isPending}
              onPress={(control) => onTap(def.tap, control)}
            />
          );
        })}
      </div>

      {record.error && (
        <div role="alert" className="mt-3 flex items-start gap-2 rounded-md border border-destructive/50 p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
          <span>Not saved: {errorMessage(record.error)}</span>
        </div>
      )}

      <div className="mt-4 flex items-center justify-between gap-3">
        <Link to="/dashboard/onboarding-master" className="text-sm font-medium text-primary underline-offset-4 hover:underline">
          Onboarding record
        </Link>
        <div className="flex items-center gap-2">
          {record.isPending && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Saving" />}
          <Button type="button" variant="ghost" className="h-11 gap-1.5" disabled={record.isPending} onClick={onSkip}>
            Skip
            <SkipForward className="h-4 w-4" aria-hidden="true" />
          </Button>
        </div>
      </div>
    </article>
  );
}
