/**
 * The Keep card (MP-316 part 1): one next step for a new hire, first thing on Home.
 *
 * Top to bottom: the next step, today (the team huddle), your person, where you stand, Stuck?.
 * Everything a hire reads comes from one server call (public.keep_card, through useKeepCard). The card
 * renders nothing unless the server says to show it, so with system_settings.keep_card_enabled off Home
 * is unchanged. It blocks nothing: no sign-in, no deal post and no page waits on any step here.
 */
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Check, LifeBuoy } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useKeepCard } from "@/hooks/useKeepCard";
import { KEEP_CARD_QUERY_KEY, KEEP_STATES, keepExamDateRange, type KeepCardData } from "@/lib/keepCard";
import { looseSupabase } from "@/lib/looseSupabase";
import { parseTeamHuddle, TEAM_HUDDLE_DEFAULT, teamHuddleSentence } from "@/lib/teamHuddle";

const isExternal = (url: string) => !url.startsWith("/");

function StepLink({ url, label, variant = "default" }: { url: string; label: string; variant?: "default" | "outline" }) {
  return isExternal(url)
    ? <Button asChild variant={variant} className="min-h-11"><a href={url} target="_blank" rel="noopener noreferrer">{label}</a></Button>
    : <Button asChild variant={variant} className="min-h-11"><Link to={url}>{label}</Link></Button>;
}

async function fileHelp(category: string, subject: string, details: string): Promise<void> {
  const { error } = await looseSupabase.rpc("apex_submit_support_request", {
    p_category: category, p_subject: subject, p_details: details, p_priority: "normal",
  });
  if (error) throw error;
}

type SelfReport = { kind: string; date?: string; npn?: string };

/** The hire's own licensing taps for the step they are on. Unlicensed hires only; the server checks every one. */
function SelfReportTaps({ stepKey, line }: { stepKey: string; line: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [examDate, setExamDate] = useState("");
  const [npn, setNpn] = useState("");

  const report = useMutation({
    mutationFn: async ({ kind, date, npn: number }: SelfReport) => {
      const { error } = await looseSupabase.rpc("keep_self_report", { p_kind: kind, p_date: date ?? null, p_npn: number ?? null });
      if (error) throw error;
    },
    onSuccess: () => {
      toast.success("Saved.");
      setOpen(false);
      setExamDate("");
      setNpn("");
      void queryClient.invalidateQueries({ queryKey: KEEP_CARD_QUERY_KEY });
    },
    onError: () => toast.error("That did not save. Try again."),
  });

  const tap = (label: string, onClick: () => void, disabled = false) => (
    <Button type="button" variant="outline" className="min-h-11" disabled={disabled || report.isPending} onClick={onClick}>{label}</Button>
  );
  const send = (kind: string) => () => report.mutate({ kind });
  const toggle = () => setOpen((o) => !o);

  switch (stepKey) {
    case "course":
      return (
        <div className="flex flex-wrap gap-2">
          {line.startsWith("Start") && tap("I started the course", send("course_started"))}
          {tap("I finished the course", send("course_finished"))}
        </div>
      );
    case "exam": {
      const { min, max } = keepExamDateRange();
      return (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">
            {tap("I booked my exam", toggle)}
            {tap("I passed", send("exam_passed"))}
            {tap("I did not pass", send("exam_failed"))}
          </div>
          {open && (
            <div className="flex flex-wrap items-end gap-2">
              <div className="space-y-1">
                <label className="block text-sm font-medium" htmlFor="keep-exam-date">What day is your exam?</label>
                <input id="keep-exam-date" type="date" min={min} max={max} value={examDate} onChange={(e) => setExamDate(e.target.value)}
                  className="min-h-11 rounded-md border border-input bg-background px-3 text-base" />
              </div>
              {tap("Save my exam date", () => report.mutate({ kind: "exam_scheduled", date: examDate }), !examDate || examDate < min || examDate > max)}
            </div>
          )}
        </div>
      );
    }
    case "fingerprints":
      return <div className="flex flex-wrap gap-2">{tap("I got fingerprinted", send("fingerprinted"))}</div>;
    case "application":
      return <div className="flex flex-wrap gap-2">{tap("I applied", send("applied"))}</div>;
    case "license":
      return (
        <div className="space-y-2">
          <div className="flex flex-wrap gap-2">{tap("I got my license", toggle)}</div>
          {open && (
            <div className="space-y-1">
              <label className="block text-sm font-medium" htmlFor="keep-npn">Your NPN</label>
              <div className="flex flex-wrap gap-2">
                <input id="keep-npn" type="text" inputMode="numeric" autoComplete="off" aria-describedby="keep-npn-help" value={npn}
                  onChange={(e) => setNpn(e.target.value.replace(/\D/g, "").slice(0, 10))}
                  className="min-h-11 w-40 rounded-md border border-input bg-background px-3 text-base" />
                {tap("Send", () => report.mutate({ kind: "npn", npn }), npn.length < 5)}
              </div>
              <p id="keep-npn-help" className="text-xs text-muted-foreground">NPN is your National Producer Number. Free lookup at nipr.com.</p>
            </div>
          )}
        </div>
      );
    default:
      return null;
  }
}

export function KeepCard() {
  const { card } = useKeepCard();
  if (!card) return null;
  return card.mode === "line" ? <KeepLine card={card} /> : <KeepCardBody card={card} />;
}

/** After a first deal and day 30 the card is one line. */
function KeepLine({ card }: { card: KeepCardData }) {
  if (!card.next) return null;
  return (
    <p role="status" data-testid="keep-line" className="rounded-lg border border-border/60 px-4 py-3 text-sm">
      <span className="font-medium">Your next step:</span> {card.next.line}{" "}
      {card.next.url && card.next.button && (isExternal(card.next.url)
        ? <a className="font-medium text-primary hover:underline" href={card.next.url} target="_blank" rel="noopener noreferrer">{card.next.button}</a>
        : <Link className="font-medium text-primary hover:underline" to={card.next.url}>{card.next.button}</Link>)}
    </p>
  );
}

function KeepCardBody({ card }: { card: KeepCardData }) {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: KEEP_CARD_QUERY_KEY });
  const [state, setState] = useState("");
  const [stuckOpen, setStuckOpen] = useState(false);
  const [stuckText, setStuckText] = useState("");
  const next = card.next;
  const huddle = parseTeamHuddle(card.huddle) ?? TEAM_HUDDLE_DEFAULT;
  const hasOpenRequest = card.request?.open === true;

  const joinedSlack = useMutation({
    mutationFn: async () => {
      const { error } = await looseSupabase.rpc("mark_slack_joined");
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Saved. You are in."); void refresh(); },
    onError: () => toast.error("That did not save. Try again."),
  });

  const pickState = useMutation({
    mutationFn: async () => {
      const { error } = await looseSupabase.rpc("keep_pick_state", { p_state: state });
      if (error) throw error;
    },
    onSuccess: () => { toast.success("Saved."); void refresh(); },
    onError: () => toast.error("That did not save. Try again."),
  });

  const help = useMutation({
    mutationFn: (input: { category: string; subject: string; details: string }) => fileHelp(input.category, input.subject, input.details),
    onSuccess: () => {
      toast.success("Got it. Our team has your request.");
      setStuckOpen(false);
      setStuckText("");
      void refresh();
    },
    onError: () => toast.error("That did not send. Try again."),
  });

  const stepName = next ? card.steps.find((s) => s.key === next.key)?.label ?? next.key : "none";

  return (
    <GlassCard className="space-y-4 border-primary/40 p-4" data-testid="keep-card">
      {/* 1. Next step */}
      <section aria-label="Your next step" className="space-y-3">
        <p className="text-sm font-semibold text-primary">{card.firstName ? `${card.firstName}, your next step` : "Your next step"}</p>
        {next ? (
          <>
            <h2 className="text-lg font-semibold leading-snug">{next.line}</h2>
            <div className="flex flex-wrap gap-2">
              {next.kind === "slack" && (
                <>
                  {next.url && <StepLink url={next.url} label={next.button ?? "Join Slack"} />}
                  <Button type="button" variant="outline" className="min-h-11" disabled={joinedSlack.isPending} onClick={() => joinedSlack.mutate()}>
                    I've joined Slack
                  </Button>
                </>
              )}
              {next.kind === "pick_state" && (
                <>
                  <label className="sr-only" htmlFor="keep-state">Your state</label>
                  <select id="keep-state" value={state} onChange={(e) => setState(e.target.value)}
                    className="min-h-11 rounded-md border border-input bg-background px-3 text-base">
                    <option value="">Choose a state</option>
                    {KEEP_STATES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                  <Button type="button" className="min-h-11" disabled={!state || pickState.isPending} onClick={() => pickState.mutate()}>
                    {next.button ?? "Save my state"}
                  </Button>
                </>
              )}
              {next.kind === "link" && next.url && <StepLink url={next.url} label={next.button ?? "Open"} />}
              {next.kind === "help" && next.helpCategory && next.helpSubject && (
                <Button type="button" className="min-h-11" disabled={help.isPending || hasOpenRequest}
                  onClick={() => help.mutate({ category: next.helpCategory!, subject: next.helpSubject!, details: `Sent from the Home card. State: ${card.state ?? "not set"}.` })}>
                  {next.button ?? "Send my request"}
                </Button>
              )}
              {next.noComputer && (
                <Button type="button" variant="outline" className="min-h-11" disabled={help.isPending || hasOpenRequest}
                  onClick={() => help.mutate({ category: "other", subject: `Find ${card.firstName ?? "me"} a computer`, details: "I do not have a computer for the dialer. Sent from the Home card." })}>
                  No computer? Tap here.
                </Button>
              )}
            </div>
            {!card.licensed && <SelfReportTaps key={next.key} stepKey={next.key} line={next.line} />}
          </>
        ) : (
          <h2 className="text-lg font-semibold leading-snug">Every step here is done.</h2>
        )}
        {card.today && (
          <p className="text-sm text-muted-foreground">
            {card.today.line}{" "}
            {card.today.url && card.today.button && <Link className="font-medium text-primary hover:underline" to={card.today.url}>{card.today.button}</Link>}
          </p>
        )}
      </section>

      {/* 2. Today */}
      <section aria-label="Today" className="space-y-2 border-t border-border/60 pt-3">
        <p className="text-sm font-semibold">Today</p>
        <p className="text-sm text-muted-foreground">{teamHuddleSentence(huddle)}</p>
        {card.inSlack && (huddle.joinUrl ?? card.slackUrl) && (
          <StepLink url={(huddle.joinUrl ?? card.slackUrl)!} label="Open Slack" variant="outline" />
        )}
      </section>

      {/* 3. Your person */}
      <section aria-label="Your person" className="space-y-1 border-t border-border/60 pt-3">
        <p className="text-sm font-semibold">Your person</p>
        <p className="text-sm text-muted-foreground">
          {card.personFirstName
            ? `${card.personFirstName} is your check-in person. Need something? Tap Stuck and your request reaches our team.`
            : "Your check-in person is not set yet. Tap Stuck and your request reaches our team."}
        </p>
      </section>

      {/* 4. Where you stand */}
      <section aria-label="Where you stand" className="space-y-2 border-t border-border/60 pt-3">
        <p className="text-sm font-semibold">Where you stand</p>
        <ol className="flex flex-wrap items-center gap-2" data-testid="keep-dots">
          {card.steps.map((s) => (
            <li key={s.key} title={s.label}
              aria-label={`${s.label}: ${s.done ? "done" : next?.key === s.key ? "your next step" : s.optional ? "optional" : "to do"}`}
              className={`inline-flex h-6 w-6 items-center justify-center rounded-full border text-xs ${
                s.done ? "border-primary bg-primary text-primary-foreground"
                  : next?.key === s.key ? "border-primary text-primary" : "border-border text-muted-foreground"}`}>
              {s.done ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : null}
            </li>
          ))}
        </ol>
        <p className="text-xs text-muted-foreground">
          {card.steps.filter((s) => s.done).length} of {card.steps.length} done. Next: {stepName}.
        </p>
      </section>

      {/* 5. Stuck? */}
      <section aria-label="Stuck" className="space-y-2 border-t border-border/60 pt-3">
        {card.request && (
          <p role="status" className="text-sm" data-testid="keep-request">
            {card.request.open
              ? `Our team has your request "${card.request.subject}"${card.request.sentOn ? ` since ${card.request.sentOn}` : ""}. Nothing you need to do.`
              : `Your request "${card.request.subject}" has an answer${card.request.answeredOn ? ` (${card.request.answeredOn})` : ""}${card.request.answer ? `: ${card.request.answer}` : "."}`}
          </p>
        )}
        {!stuckOpen ? (
          <Button type="button" variant="outline" className="min-h-11" onClick={() => setStuckOpen(true)}>
            <LifeBuoy className="mr-1.5 h-4 w-4" aria-hidden="true" /> Stuck?
          </Button>
        ) : (
          <div className="space-y-2">
            <label className="text-sm font-medium" htmlFor="keep-stuck">What are you stuck on?</label>
            <textarea id="keep-stuck" value={stuckText} onChange={(e) => setStuckText(e.target.value)} rows={3} maxLength={1000}
              className="w-full rounded-md border border-input bg-background p-3 text-base" />
            <div className="flex flex-wrap gap-2">
              <Button type="button" className="min-h-11" disabled={stuckText.trim().length < 10 || help.isPending}
                onClick={() => help.mutate({ category: card.licensed ? "other" : "licensing_training", subject: `Stuck on: ${stepName}`, details: stuckText.trim() })}>
                Send to our team
              </Button>
              <Button type="button" variant="ghost" className="min-h-11" onClick={() => setStuckOpen(false)}>Cancel</Button>
            </div>
            <p className="text-xs text-muted-foreground">Write at least a sentence so we can help the first time.</p>
          </div>
        )}
      </section>
    </GlassCard>
  );
}

export default KeepCard;
