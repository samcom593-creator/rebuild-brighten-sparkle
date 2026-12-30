import { capturedDeal } from "@/lib/capturedDeal";
import type { Capture } from "@/lib/leadCapture";
import { LeadCapture } from "@/components/leads/LeadCapture";
import { clientBirthDate } from "@/components/ClientAge";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAssignedDialWork } from "@/hooks/useAssignedDialWork";
import { assignedQueueFor, useAssignedDialQueue } from "@/lib/assignedDialQueue";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ArrowLeft, ArrowRight, ArrowUpRight, ChevronDown, ChevronUp, CirclePause, CirclePlay, Coffee, PhoneMissed, Voicemail, Headphones, Loader2, LogOut, Mic, MicOff, Pause, Phone, PhoneCall, PhoneIncoming, PhoneOff, Search, Settings2, TriangleAlert, UserPlus, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { GalaxyBringIn } from "@/components/dialer/GalaxyBringIn";
import { GalaxyDialPad } from "@/components/dialer/GalaxyDialPad";
import { DialerSoldDeals } from "@/components/dialer/DialerSoldDeals";
import { GalaxyScriptView } from "@/components/dialer/GalaxyScriptView";
import { GalaxyRunScore } from "@/components/dialer/GalaxyRunScore";
import { clientCallTime, clientCallTimeText } from "@/lib/clientCallTime";
import { breakStreak, loadRun, recordCall, runFlash, runTotals, saveRun, type DialerRun } from "@/lib/galaxyDialerRun";
import { bringInCommand, type Helper, type HelperOnCall } from "@/lib/galaxyDialerHelpers";
import "@/styles/galaxy-dialer-more.css";
import { useDialerState } from "@/hooks/useDialerState";
import { setPhoneMuted, useGalaxyPhone } from "@/lib/galaxyPhone";
import {
  CALL_OUTCOMES,
  PENDING_MS,
  birthDateLabel,
  callView,
  dialerContactNotes,
  dialerStateName,
  fillScript,
  formatCallClock,
  heardObjections,
  leadAge,
  leadHistoryLine,
  leadLocalTime,
  leadName,
  objectionLabel,
  objectionsForStep,
  pastObjections,
  plainAlert,
  approvedScriptSteps,
  sendDialerCommand,
  insightChips,
  callFirstLine,
  profileFacts,
  profileNotes,
  soldLeadFromCall,
  soldNeedsCheck,
  nameCase,
  type CallFirstItem, policyholderRows,
  type CallOutcome,
  type DialerCommand,
  type LeadCard,
  type PendingMove,
  type SoldLead,
  type LeadsNote } from "@/lib/galaxyDialer";
import { outcomeStep, screenBaseline } from "@/lib/galaxyDialerLine";
import { formatPhoneDisplay } from "@/lib/phone";
import { typedPhone10 } from "@/lib/galaxyDialPad";

type Props = {
  session: { login: string; pass: string };
  agentName: string;
  /** What the dialer's own count says about the leads in this campaign. Null when unknown. */
  leadsNote?: LeadsNote | null;
  /** Start over from the Start button (new sign-in). */
  onRestart: () => void;
  /** Show or hide the dialer's own page underneath (transfers, keypad). */
  engineShown: boolean;
  onToggleEngine: () => void;
  /** Opens the Headset and speaker panel (pick microphone and speaker). */
  onHeadset?: () => void;
  /** Smart pool line: Start presses Dial Next, and the screen presses it again after every saved outcome. */
  pool?: boolean;
  /** Off the dialer page: the same line as a bar in the corner (state, hold, hang up, a way back). */
  compact?: boolean;
  /** Back to the dialer page. */
  onOpen?: () => void;
};

type ScriptRow = { id: string; title: string; body: string; category: string; tags: string[] | null };

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const db = supabase as unknown as { rpc: Rpc };

/** The dialer takes an outcome only after its own outcome step has been open for a moment. */
const OUTCOME_SETTLE_MS = 1600;

/** The one clock on the screen. Ticks once a second while it is drawn. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

const POOL_NEXT_MS = 8000;

/** Outcomes a number key may save. Sold and Do not call never: they take a deliberate click. */
function outcomeHasKey(o: CallOutcome): boolean {
  return o.code !== "SALE" && o.code !== "DNC";
}

/** Now, as a datetime-local value, so a call-back can be later today. */
function localInputNow(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Tomorrow at the same hour, as the value a datetime-local input wants. */
function defaultCallbackValue(): string {
  const d = new Date(Date.now() + 24 * 3600_000);
  d.setMinutes(0, 0, 0);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
}

/**
 * Galaxy's own call screen (MP-311). One thing on screen at a time: start, dialing, the person on the line, the outcome.
 * The dialer's agent page runs underneath and never shows unless the agent opens "More controls".
 */
/**
 * Mute for the Galaxy phone (Sam 12-10: "how does the dialer not have a mute button"). It stops the agent's mic on the
 * line; the bar inside shows the mic moving while they are heard, so a dead mic shows up before the customer says so.
 */
function MuteButton({ compact = false }: { compact?: boolean }) {
  const muted = useGalaxyPhone((s) => s.muted);
  const level = useGalaxyPhone((s) => s.level);
  const onLine = useGalaxyPhone((s) => s.status === "oncall");
  const base = compact ? "gcs__mini-btn gcs__mini-btn--mute" : "gcs__btn gcs__btn--mute";
  return (
    <button type="button" className={muted ? `${base} is-on` : base} aria-pressed={muted} disabled={!onLine}
      onClick={() => setPhoneMuted(!muted)} title={onLine ? (muted ? "Unmute (M)" : "Mute (M)") : "Your phone is not on the line"}>
      {muted ? <MicOff className={compact ? "size-4" : "size-5"} aria-hidden /> : <Mic className={compact ? "size-4" : "size-5"} aria-hidden />}
      {muted ? "Unmute" : "Mute"}
      {!muted && onLine ? <span className="gcs__mic" aria-hidden><i style={{ transform: `scaleY(${(0.12 + level * 0.88).toFixed(2)})` }} /></span> : null}
    </button>
  );
}

/** What the Galaxy phone is doing when it is not simply on the line. Nothing shows for seats on the dialer's own phone. */
function PhoneStrip({ compact, onRing, onRestart }: { compact: boolean; onRing: () => void; onRestart: () => void }) {
  const status = useGalaxyPhone((s) => s.status);
  const error = useGalaxyPhone((s) => s.error);
  const answered = useGalaxyPhone((s) => s.answered);
  const since = useGalaxyPhone((s) => s.since);
  // The first ring takes a few seconds after sign-in; only after 45 seconds without it is the phone called missing.
  const waiting = answered === 0 && Date.now() - since < 45_000;
  if (status === "off" || status === "oncall") return null;
  const cls = compact ? "gcs__mini-note gcs__phone" : "gcs__notice gcs__phone";
  if (status === "failed") {
    return (
      <p className={`${cls} gcs__phone--bad`} role="alert">
        <TriangleAlert className="size-4" aria-hidden />{error ?? "Your phone did not connect."}
        <button type="button" onClick={onRestart}>Start again</button>
      </p>
    );
  }
  if (status === "connecting" || status === "ringing" || waiting) {
    return <p className={cls} role="status"><Loader2 className="size-4 animate-spin" aria-hidden />{status === "ringing" ? "Your phone is picking up..." : status === "connecting" ? "Connecting your phone..." : "The dialer is ringing your phone in..."}</p>;
  }
  return (
    <p className={`${cls} gcs__phone--bad`} role="alert">
      <TriangleAlert className="size-4" aria-hidden />Your phone is not on the line, so you will not hear calls.
      <button type="button" onClick={onRing}><PhoneIncoming className="size-4" aria-hidden />Ring my phone</button>
    </p>
  );
}

export function GalaxyCallScreen({ session, agentName, leadsNote = null, onRestart, engineShown, onToggleEngine, onHeadset, pool = false, compact = false, onOpen }: Props) {
  const feed = useDialerState(session.login, true);
  const now = useNow();
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [baseline, setBaseline] = useState<string | null | undefined>(undefined);
  const [startedAt] = useState(() => Date.now());
  const pos = useDialerEngine(s => s.posOnly);
  const posRunning = useDialerEngine(s => s.posRunning);
  const setPosRunning = useDialerEngine.getState().setPosRunning;
  const posAttempted = useRef(new Set<string>());
  const [breakAfter, setBreakAfter] = useState(false);
  const [notes, setNotes] = useState("");
  const notesRef = useRef("");
  notesRef.current = notes;
  const [savedOutcome, setSavedOutcome] = useState<{ label: string; at: number; call: string | null } | null>(null);
  // An outcome tapped before the dialer's own outcome step is open waits here.
  const [queued, setQueued] = useState<{ outcome: CallOutcome; callbackAt?: Date; call: string | null } | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const [callbackOpen, setCallbackOpen] = useState(false);
  const [callbackAt, setCallbackAt] = useState(defaultCallbackValue);
  const [sendFailed, setSendFailed] = useState(false);
  const [hasTakenCall, setHasTakenCall] = useState(false);
  // Sold goes straight into Post a Deal (Sam 12-10): the person from the call, kept after the dialer moves on.
  const captured = useRef<{item:string; data:Capture} | null>(null);
  const [sold, setSold] = useState<SoldLead[]>([]);
  const [soldOpen, setSoldOpen] = useState<string | null>(null);
  // Sold on a call shorter than 30 seconds asks first (the call it is for).
  const [checkSold, setCheckSold] = useState<string | null>(null);
  const scriptKey = "gx:script-hidden:" + session.login;
  const [hideScript, setHideScript] = useState(() => {
    try { return localStorage.getItem(scriptKey) === "1"; } catch { return false; }
  });
  const toggleScript = () => {
    setHideScript(!hideScript);
    try { localStorage.setItem(scriptKey, hideScript ? "0" : "1"); } catch { return; }
  };
  const [step, setStep] = useState(0);
  const [openObjection, setOpenObjection] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  // Sam, 2026-12-09: "easier to find the rejections" (typed search over the pushback lines) and
  // "merge in someone to help or close" (a teammate rung into the live call).
  const [find, setFind] = useState("");
  const [helpOpen, setHelpOpen] = useState(false);
  const [helper, setHelper] = useState<HelperOnCall | null>(null);
  const [mergeBusy, setMergeBusy] = useState(false);
  const mergeLock = useRef(false);
  // Bring in help asks on the site first (Sam 12-10): the teammate's whole screen asks them, and their Join rings their
  // phone into this call by itself. Ring now skips the wait.
  const [asking, setAsking] = useState<{ id: string; helper: Helper; at: number; call: string; result?: "declined" | "expired" } | null>(null);
  // The agent's own run today (Sam 12-19: gamify the dialing). Kept per login and day in this browser.
  const [run, setRun] = useState<DialerRun>(() => loadRun(session.login));
  const [runFlashText, setRunFlashText] = useState<{ text: string; at: number } | null>(null);
  const totals = useMemo(() => runTotals(run), [run]);
  // A sale pauses the dialer so the deal gets posted; that pause is a win, so it never ends the streak.
  const pauseIsForSale = useRef(false);
  useEffect(() => { saveRun(session.login, run); }, [session.login, run]);
  const scriptBodyRef = useRef<HTMLDivElement | null>(null);
  const stepsRef = useRef<HTMLDivElement | null>(null);
  const hungUpFor = useRef<string | null>(null);
  const notesFor = useRef<string | null>(null);

  // The row as it stood when this session began. Until it changes, it describes an earlier session.
  useEffect(() => {
    if (baseline === undefined && feed.loaded) setBaseline(feed.state?.updated_at ?? null);
  }, [baseline, feed.loaded, feed.state]);

  // Smart pool: the dialer sits "paused" between calls; while the agent wants calls, that is "dialing" to them.
  const [keepDialing, setKeepDialing] = useState(false);
  // A typed number or a call back on its way to the dialer (shown until the call starts, or 20 seconds).
  const [dialingTo, setDialingTo] = useState<{
    label: string; at: number; phone10: string; previousCall: string | null; callFirstId?: string;
  } | null>(null);
  const sendingDial = useRef(false);
  // One outcome save at a time: a second tap while the first is still on its way is ignored.
  const outcomeSaving = useRef(false);
  // The customer on hold, for this call only.
  const [heldFor, setHeldFor] = useState<string | null>(null);
  // The bar on other pages can fold to one line so it never sits on a page's own buttons. A new call or an ended call
  // opens it again.
  const [folded, setFolded] = useState(false);
  const lastNextAt = useRef(0);
  const rawState = feed.state;
  const state = pool && keepDialing && (rawState?.status === "paused" || rawState?.status === "saved") ? { ...rawState, status: "ready" as const } : rawState;
  // The dial page's quiet-line mover reads this (never moves an agent who is on a call).
  const runAt = useDialerEngine((s) => s.run?.at);
  const assignedUser = useDialerEngine(s => s.run?.userId);
  const assigned = useAssignedDialQueue(s => assignedQueueFor(s.queue, assignedUser));
  const assignedHere = !!assigned?.items.length;
  const phoneStatus = useGalaxyPhone(s => s.status);
  // The fallback snapshot omits the event name. On the login event its
  // timestamps match. A later explicit Pause is a different update.
  const initialLoginPause = !feed.stale && rawState?.status === "paused" && !!rawState.session_started_at &&
    rawState.status_at === rawState.session_started_at &&
    (rawState.event === "logged_in" || (!rawState.event && rawState.updated_at === rawState.session_started_at)) &&
    runAt !== undefined && Date.parse(rawState.session_started_at) >= runAt - 2_000;
  const rawStatus = !feed.stale && (initialLoginPause || (baseline !== undefined && rawState?.updated_at !== baseline)) ? rawState?.status ?? null : null;
  useEffect(() => { useDialerEngine.getState().setCallStatus(rawStatus, initialLoginPause); }, [rawStatus, initialLoginPause]);
  // The first row this screen read can already be the sign-in (a slow first read). A sign-in that came on the live
  // channel happened after this screen subscribed, so it is this line's and the screen moves on. A snapshot read can
  // only be dated with this browser's clock, so it keeps waiting for the next change, or Try again.
  const loginSeenLive = initialLoginPause && rawState?.event === "logged_in";
  const view = baseline === undefined ? "connecting" : callView(state, pending, now, screenBaseline(baseline, loginSeenLive), feed.statusSeenAt);
  const lead = state?.lead ?? null;
  const contactNotes = dialerContactNotes(lead?.comments);
  const callKey = state?.lead_id ? `${state.lead_id}|${state.call_started_at ?? ""}` : null;
  // Galaxy phone: Mute lives on this screen. The agent's line stays up between customers, so a mute left on from the
  // last call is lifted the moment a new person answers; they must hear the agent from the first word.
  const galaxyPhone = useGalaxyPhone((s) => s.status !== "off");
  const muted = useGalaxyPhone((s) => s.muted);
  useEffect(() => { if (callKey && useGalaxyPhone.getState().muted) setPhoneMuted(false); }, [callKey]);

  const send = useCallback(async (cmd: DialerCommand) => {
    if (cmd.fn === "pause" || cmd.fn === "resume" || cmd.fn === "logout" || cmd.fn === "dial_number") {
      useDialerEngine.getState().markManualControl(cmd.fn !== "resume");
    }
    const ok = await sendDialerCommand(session, cmd);
    setSendFailed(!ok);
    return ok;
  }, [session]);

  // A new person on the line: start their notes from what is already on file, count the call.
  useEffect(() => {
    if (!callKey || state?.status !== "incall") return;
    if (notesFor.current !== callKey) {
      notesFor.current = callKey;
      setNotes(contactNotes);
      setCallbackOpen(false);
      setCallbackAt(defaultCallbackValue());
      setUnsaved(false);
      setQueued(null);
      setSavedOutcome(null);
      setStep(0);
      setOpenObjection(null);
      setShowAll(false);
      setCheckSold(null);
    }
    setHasTakenCall(true);
  }, [callKey, state?.status, contactNotes]);

  // They hung up first: end our side so the dialer opens the outcome step. Once per call.
  useEffect(() => {
    if (rawStatus === "dead" && state?.dialer_user === session.login && callKey && hungUpFor.current !== callKey) {
      hungUpFor.current = callKey;
      // The notes box closes with the call: what the agent typed reaches the dialer first.
      const text = notesRef.current.trim();
      if (text && text !== contactNotes) void send({ fn: "notes", text });
      void send({ fn: "hangup" });
    }
  }, [rawStatus, state?.dialer_user, session.login, callKey, send, contactNotes]);

  // The dialer takes an outcome only once its own outcome step is open. A tap before that waits here.
  useEffect(() => {
    if (!queued) return;
    // The call it was for is gone (the dialer moved on some other way): drop it, never apply it to the next person.
    if (queued.call !== callKey || !(state?.status === "incall" || state?.status === "dead" || state?.status === "dispo")) { setQueued(null); return; }
    if (state.status !== "dispo") return;
    const wait = Math.max(0, OUTCOME_SETTLE_MS - (Date.now() - feed.statusSeenAt));
    const t = window.setTimeout(() => {
      setQueued(null);
      void send({ fn: "outcome", code: queued.outcome.code, callbackAt: queued.callbackAt, note: notesRef.current.trim() || undefined });
    }, wait);
    return () => window.clearTimeout(t);
  }, [queued, callKey, state?.status, feed.statusSeenAt, send]);

  // "Pause after this call": the dialer goes back to dialing after an outcome, so pause it the moment it does.
  useEffect(() => {
    if (!breakAfter && !pos && !assignedHere) return;
    if ((assignedHere || pos) && !rawStatus) return;
    if (state?.status === "ready" || state?.status === "saved") {
      if (!pauseIsForSale.current) setRun(breakStreak);
      pauseIsForSale.current = false;
      setBreakAfter(false);
      setPending({ to: "paused", at: Date.now() });
      void send({ fn: "pause" });
    } else if (state?.status === "paused" || state?.status === "offline") {
      if (pos) setPending(p => p?.to === "paused" || p?.to === "saved" ? null : p);
      setBreakAfter(false);
    }
  }, [pos, breakAfter, state?.status, send, assignedHere, rawStatus]);

  // An outcome that the dialer never took: the wait runs out and the choices come back, with a plain notice.
  useEffect(() => {
    if (pending?.to !== "saved") return;
    const t = window.setTimeout(() => {
      setPending((p) => (p && p.to === "saved" ? null : p));
    }, PENDING_MS + 200);
    return () => window.clearTimeout(t);
  }, [pending]);
  useEffect(() => {
    if (view === "wrap" && savedOutcome && savedOutcome.call === callKey && now - savedOutcome.at > PENDING_MS && (state?.status === "dispo" || state?.status === "dead")) {
      setUnsaved(true);
      setSavedOutcome(null);
    }
  }, [view, savedOutcome, callKey, now, state?.status]);

  // Smart pool: press Dial Next whenever the agent is between calls and still wants calls (every 8s at most, so an empty
  // pool or a closed calling window does not hammer the dialer).
  useEffect(() => {
    if (!pool || !keepDialing || breakAfter || assignedHere) return;
    const between = rawState?.status === "paused" || rawState?.status === "ready" || rawState?.status === "saved";
    if (!between || Date.now() - lastNextAt.current < POOL_NEXT_MS) return;
    lastNextAt.current = Date.now();
    void send({ fn: "dial_next" });
  }, [pool, keepDialing, breakAfter, rawState?.status, now, send, assignedHere]);
  // "Pause after this call" on the pool: stop pressing Dial Next once the outcome is saved.
  useEffect(() => {
    if (pool && breakAfter && (rawState?.status === "paused" || rawState?.status === "saved" || rawState?.status === "ready")) {
      if (!pauseIsForSale.current) setRun(breakStreak);
      pauseIsForSale.current = false;
      setKeepDialing(false);
      setBreakAfter(false);
    }
  }, [pool, breakAfter, rawState?.status]);

  const startCalling = () => {
    if (assignedHere) { useAssignedDialQueue.getState().resume(); return; }
    if (pos) return;
    setPending({ to: "ready", at: Date.now() });
    if (pool) { setKeepDialing(true); lastNextAt.current = Date.now(); void send({ fn: "dial_next" }); return; }
    void send({ fn: "resume" });
  };
  const pauseCalling = () => { if (assignedHere) useAssignedDialQueue.getState().pause(); setRun(breakStreak); setKeepDialing(false); setPending({ to: "paused", at: Date.now() }); void send({ fn: "pause" }); };
  // The dialer places a typed call only while the agent is paused, and the pool must not press Dial Next over it.
  const dialNumber = async (phone10: string, label: string, callFirstId?: string) => {
    if (sendingDial.current) return false;
    sendingDial.current = true;
    try {
      setKeepDialing(false);
      setBreakAfter(false);
      lastNextAt.current = Date.now();
      if (rawState?.status === "ready") {
        if (!await send({ fn: "pause" })) return false;
        await new Promise((r) => window.setTimeout(r, 900));
      }
      const request = { label, at: Date.now(), phone10, previousCall: callKey, callFirstId };
      setDialingTo(request);
      const sent = await send({ fn: "dial_number", phone: phone10 });
      if (!sent) setDialingTo((current) => current === request ? null : current);
      return sent;
    } finally {
      sendingDial.current = false;
    }
  };
  const callPhone = typedPhone10(lead?.phone_number ?? "") || typedPhone10(lead?.vendor_lead_code ?? "");
  const onCall = state?.status === "incall" || state?.status === "dead" || state?.status === "dispo";
  const assignedWork = useAssignedDialWork({
    userId: assignedUser, key: callKey, phone: callPhone, leadId: state?.lead_id, status: rawStatus, now,
    canDial: rawStatus === "paused" && view === "paused" && !compact && !engineShown &&
      (phoneStatus === "oncall" || phoneStatus === "off") &&
      !sendingDial.current && (!dialingTo || now - dialingTo.at >= 20_000),
    dial: dialNumber,
  });
  useEffect(() => {
    if (!assignedHere) return;
    setKeepDialing(false);
    useDialerEngine.getState().markManualControl(true);
  }, [assignedHere]);
  const hangUp = () => {
    if (callKey) hungUpFor.current = callKey;
    setPending({ to: "wrap", at: Date.now() });
    void send({ fn: "hangup" });
  };
  const saveNotes = () => {
    const text = notes.trim();
    if ((state?.status === "incall" || state?.status === "dead") && text !== contactNotes) void send({ fn: "notes", text });
  };
  const chooseOutcome = (outcome: CallOutcome, when?: Date) => {
    if (outcomeSaving.current) return;
    // Sold: the dialer pauses after saving it and the deal form opens with this person in it, so the next call does not
    // ring in while the agent is posting (Izayah sold on 12-10, kept dialing, and the deal was never posted).
    const isSale = outcome.code === "SALE";
    if (pos && (isSale || breakAfter)) setPosRunning(false);
    const assignedResult = assignedWork.captureOutcome(callKey, outcome.code, when, notes.trim(), isSale || breakAfter || !assigned?.enabled);
    if (assignedHere) setBreakAfter(true);
    if (isSale) {
      useDialerEngine.getState().markManualControl(true);
      const s = soldLeadFromCall(lead, card.data ?? null);
      if (s) {
        if (assignedResult && assignedWork.confirmedItem && captured.current?.item === assignedWork.confirmedItem) {
          s.captured = capturedDeal(assignedWork.confirmedItem,captured.current.data,s);
        }
        setSold((list) => [...list.filter((x) => x.key !== s.key), s]);
        setSoldOpen(s.key);
      }
      pauseIsForSale.current = true;
      setBreakAfter(true);
    }
    if (callKey) {
      // The run counts the call once; a second tap on the same call (a save that did not go through) replaces it.
      const next = recordCall(run, callKey, outcome.code, talkSec);
      const flash = runFlash(runTotals(run), runTotals(next));
      setRun(next);
      if (flash) setRunFlashText({ text: flash, at: Date.now() });
    }
    setUnsaved(false);
    setSavedOutcome({ label: outcome.label, at: Date.now(), call: callKey });
    setPending({ to: "saved", at: Date.now(), then: pos || breakAfter || isSale || assignedResult || assignedHere ? "paused" : "ready" });
    setCallbackOpen(false);
    const next = outcomeStep({ status: state?.status ?? null, fresh: !feed.stale, sinceStatusMs: Date.now() - feed.statusSeenAt, settleMs: OUTCOME_SETTLE_MS });
    if (next === "send") {
      outcomeSaving.current = true;
      void send({ fn: "outcome", code: outcome.code, callbackAt: when, note: notes.trim() || undefined }).finally(() => { outcomeSaving.current = false; });
      return;
    }
    // Still "dead": the automatic hang-up did not take, and the dialer opens its outcome step only after one does.
    if (next === "hang-up-then-wait") {
      if (callKey) hungUpFor.current = callKey;
      void send({ fn: "hangup" });
    }
    setQueued({ outcome, callbackAt: when, call: callKey });
  };
  const quickOutcome = (code: string) => {
    const o = CALL_OUTCOMES.find((x) => x.code === code);
    if (!o) return;
    hangUp();
    chooseOutcome(o);
  };
  // Number keys on the outcome step. Sold and Do not call take a click on purpose: a stray key must never record a
  // sale or a permanent do-not-call. Ignored while typing in a field.
  const onWrapKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onWrapKey.current = (e) => {
    // Off the dialer page the agent is typing elsewhere: keys there never save an outcome.
    if (compact || view !== "wrap" || e.metaKey || e.ctrlKey || e.altKey || e.repeat) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    const o = CALL_OUTCOMES[Number.parseInt(e.key, 10) - 1];
    if (!o || !outcomeHasKey(o)) return;
    e.preventDefault();
    if (o.needsTime) setCallbackOpen(true); else chooseOutcome(o);
  };
  // M mutes and unmutes the Galaxy phone on the dialer page (never on other pages, where the agent is typing).
  const onMuteKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onMuteKey.current = (e) => {
    if (compact || e.metaKey || e.ctrlKey || e.altKey || e.repeat || (e.key !== "m" && e.key !== "M")) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    const ph = useGalaxyPhone.getState();
    if (ph.status !== "oncall") return;
    e.preventDefault();
    setPhoneMuted(!ph.muted);
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => onMuteKey.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => onWrapKey.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  const ringPhone = () => { void send({ fn: "ring_phone" }); };
  const endSession = () => {
    if (assignedHere) useAssignedDialQueue.getState().pause("Session ended. Review the last lead before continuing.");
    setPending({ to: "ended", at: Date.now() });
    void send({ fn: "logout" });
  };

  useEffect(() => { if (view === "incall" || view === "wrap") setFolded(false); }, [view]);
  const notice = plainAlert(state?.alert ?? null);
  const dialPending = !!dialingTo && now - dialingTo.at < 20_000;
  const onHold = !!callKey && heldFor === callKey;
  const dialMissed = !!dialingTo && !dialPending;
  const dialAlert = dialingTo && state?.alert_at && Date.parse(state.alert_at) >= dialingTo.at - 1000 ? plainAlert(state.alert) : null;
  const waitedSec = Math.floor((now - feed.statusSeenAt) / 1000);
  const callSec = feed.callSeenAt ? (now - feed.callSeenAt) / 1000 : 0;
  // How long they talked: the call clock as it stood the last moment the call was live (it keeps running on the outcome step).
  const talkRef = useRef<{ call: string; sec: number } | null>(null);
  if (state?.status === "incall" && callKey) talkRef.current = { call: callKey, sec: callSec };
  const talkSec = talkRef.current && talkRef.current.call === callKey ? talkRef.current.sec : null;
  const firstName = (lead?.first_name ?? "").trim();
  const sessionSec = (now - startedAt) / 1000;
  const slowConnect = view === "connecting" && sessionSec > 25;

  const scripts = useQuery({
    queryKey: ["galaxy-dialer", "scripts", "verbatim"],
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<ScriptRow[]> => {
      const { data, error } = await supabase.from("sales_scripts").select("id,title,body,category,tags").eq("is_active", true).in("category", ["inbound", "objections"]).order("sort_order").limit(20);
      if (error) throw error;
      return (data ?? []) as ScriptRow[];
    },
  });
  const mainScript = useMemo(() => scripts.data?.find((s) => s.category === "inbound" &&
    s.id === "31e1a74f-a55b-425a-a3e5-562c7a7bda01" && s.tags?.includes("dialer-verbatim")) ?? null, [scripts.data]);
  const objections = useMemo(() => (scripts.data ?? []).filter((s) => s.category === "objections"), [scripts.data]);
  const steps = useMemo(() => (mainScript ? approvedScriptSteps(mainScript.body) : []), [mainScript]);
  const current = steps[Math.min(step, Math.max(0, steps.length - 1))] ?? null;
  const here = useMemo(() => objectionsForStep(current, objections), [current, objections]);
  const hereIds = useMemo(() => new Set(here.map((o) => o.id)), [here]);
  const found = useMemo(() => {
    const words = find.toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) return null;
    return objections.filter((o) => words.every((w) => (o.title + " " + o.body).toLowerCase().includes(w)));
  }, [find, objections]);
  const opened = openObjection ? objections.find((o) => o.id === openObjection) ?? null : null;
  // A new call: the helper from the last one is gone and the panel is closed.
  useEffect(() => { setHelper(null); setHelpOpen(false); setFind(""); }, [callKey]);
  const mergeCall = useRef({key:callKey,status:rawStatus});
  mergeCall.current = {key:callKey,status:rawStatus};
  const validMergeCall = (key: string | null) => !!key && mergeCall.current.key === key && mergeCall.current.status === "incall";
  const mergeAction = async (command: DialerCommand, next: HelperOnCall | null) => {
    if (!validMergeCall(callKey) || mergeLock.current) return;
    mergeLock.current = true; setMergeBusy(true);
    try {
      const sent = await send(command);
      if (sent && validMergeCall(callKey)) { setHelper(next); setHelpOpen(false); }
    } finally { mergeLock.current = false; setMergeBusy(false); }
  };
  const bringIn = (h: Helper) => {
    if (!typedPhone10(h.phone)) return;
    void mergeAction(bringInCommand(h), {name:h.name,at:Date.now()});
  };
  const dropHelper = () => { void mergeAction({fn:"drop_helper"},null); };
  const handOff = () => {
    if (!helper?.confirmed) return;
    if (assignedHere) useAssignedDialQueue.getState().pause("Call handed off. Review its outcome in My Leads.");
    void mergeAction({fn:"leave_3way"},null);
  };
  const toTop = () => { if (scriptBodyRef.current) scriptBodyRef.current.scrollTop = 0; };
  const goStep = (i: number) => { setStep(i); setOpenObjection(null); setShowAll(false); toTop(); };
  // Left and right arrows walk the script steps on a live call (never while typing, never off the dialer page).
  const onStepKey = useRef<(e: KeyboardEvent) => void>(() => {});
  onStepKey.current = (e) => {
    if (hideScript || compact || view !== "incall" || steps.length < 2 || e.metaKey || e.ctrlKey || e.altKey || (e.key !== "ArrowRight" && e.key !== "ArrowLeft")) return;
    const t = e.target as HTMLElement | null;
    if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
    const to = Math.min(steps.length - 1, Math.max(0, step + (e.key === "ArrowRight" ? 1 : -1)));
    e.preventDefault();
    if (to !== step) goStep(to);
  };
  useEffect(() => {
    const h = (e: KeyboardEvent) => onStepKey.current(e);
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  const stepNames = useMemo(() => steps.map((s) => ({ title: s.title, short: s.short })), [steps]);
  const openPushback = (id: string) => { setOpenObjection(id); setShowAll(false); toTop(); };
  // Keep the step in play in view when the row of steps is wider than the panel.
  useEffect(() => {
    const row = stepsRef.current, on = row?.querySelector<HTMLElement>(".is-on");
    if (row && on) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.clientWidth) / 2;
  }, [step, openObjection]);

  // What we hold on the person on the line. Asked once per call; the database answers only for this agent's live call.
  // Call these first: the agent's own call-backs that came due (the dialer never rings those by itself) and warm leads
  // for the closers (Sam 12-11). Only while waiting for a call.
  const waiting = view === "paused" || view === "ready";
  const callFirst = useQuery({
    queryKey: ["galaxy-dialer", "call-first", session.login, pos],
    enabled: waiting,
    refetchInterval: waiting ? 60_000 : false,
    retry: 1,
    queryFn: async (): Promise<CallFirstItem[]> => {
      const { data, error } = await db.rpc("galaxy_my_call_first");
      if (error) throw error;
      return Array.isArray(data) ? (data as CallFirstItem[]) : [];
    },
  });
  const { refetch: refetchCallFirst } = callFirst;
  useEffect(() => {
    if (!dialingTo || feed.stale || !onCall || !callKey || callKey === dialingTo.previousCall) return;
    setDialingTo(null);
    if (pos && callPhone !== dialingTo.phone10) setPosRunning(false);
    // A command acknowledgment is not a call. Preserve the task if the dialer
    // declines the attempt or a different call arrives.
    if (dialingTo.callFirstId && callPhone === dialingTo.phone10 && Date.now() - dialingTo.at <= 60_000) {
      void db.rpc("galaxy_call_first_done", { p_id: Number(dialingTo.callFirstId) })
        .then(() => refetchCallFirst());
    }
  }, [dialingTo, feed.stale, onCall, callKey, callPhone, refetchCallFirst, pos, setPosRunning]);
  const callFirstDial = (item: CallFirstItem) => {
    const { name } = callFirstLine(item);
    void dialNumber(item.phone10, name || formatPhoneDisplay(item.phone10), item.id);
  };
  const visibleRows = pos ? policyholderRows(callFirst.data) : callFirst.data?.filter(item => item.kind !== "policyholder");
  // Only dispatch from a fresh, idle line. A matching call event, never the
  // command acknowledgement, completes the task. Never resume the general pool.
  const nextPos = visibleRows?.find(item => !posAttempted.current.has(item.phone10));
  const posReady = pos && posRunning && !assignedHere && !compact && !engineShown &&
    rawStatus === "paused" && view === "paused" && !breakAfter && pending?.to !== "ended" &&
    (phoneStatus === "oncall" || phoneStatus === "off");
  useEffect(() => {
    if (!posRunning) return;
    if (!pos || assignedHere || dialAlert || dialMissed || callFirst.isError) {
      setPosRunning(false);
      return;
    }
    if (!posReady || dialingTo || sendingDial.current || callFirst.isFetching ||
        !callFirst.isFetchedAfterMount || !nextPos) return;
    if (Date.now() - callFirst.dataUpdatedAt > 5000) {
      void refetchCallFirst();
      return;
    }
    if (posAttempted.current.has(nextPos.phone10)) return;
    posAttempted.current.add(nextPos.phone10);
    void dialNumber(nextPos.phone10, callFirstLine(nextPos).name || formatPhoneDisplay(nextPos.phone10), nextPos.id)
      .then(sent => { if (!sent) setPosRunning(false); });
  }, [pos, posRunning, assignedHere, posReady, dialingTo, dialAlert, dialMissed, nextPos,
      callFirst.isError, callFirst.isFetching, callFirst.isFetchedAfterMount, callFirst.dataUpdatedAt,
      refetchCallFirst, setPosRunning, dialNumber]);
  const callFirstBlock = !assignedHere && !pos && visibleRows?.length && !dialPending ? (
    <section className="gcs__first" aria-label="Call these first">
      <b>Call these first</b>
      <ul>
        {visibleRows.map((i) => {
          const l = callFirstLine(i);
          return (
            <li key={i.id}>
              <span>
                <strong>{l.name || formatPhoneDisplay(i.phone10)}{i.state ? <small>{dialerStateName(i.state)}</small> : null}</strong>
                <em>{l.why}</em>
              </span>
              <button type="button" className="gcs__btn gcs__btn--go gcs__first-call" onClick={() => void callFirstDial(i)}>
                <PhoneCall className="size-5" aria-hidden />Call
              </button>
            </li>
          );
        })}
      </ul>
    </section>
  ) : null;
  const card = useQuery({
    queryKey: ["galaxy-dialer", "lead-card", callKey, lead?.phone_number ?? ""],
    enabled: !!callKey && onCall && !!lead,
    staleTime: Infinity,
    retry: 2,
    queryFn: async (): Promise<LeadCard | null> => {
      const { data, error } = await db.rpc("galaxy_my_dialer_lead_card");
      if (error) throw error;
      const result = data as LeadCard | null;
      if (result?.phone10 && callPhone && result.phone10 !== callPhone) throw new Error("Waiting for current client");
      return result ?? null;
    },
  });
  // File information is separate from what someone actually said. The server also
  // returns the line as a tagged summary for calls on an already-open older client.
  const context = card.data?.profile?.notes?.find(n => n?.kind === "lead_context")?.text;
  const info = card.data?.lead ?? null;
  const policyName = card.data?.policy?.client_name;
  const displayName = policyName?.trim() || leadName(lead);
  const city = (lead?.city ?? "").trim() || (info?.city ?? "").trim();
  const stateCode = ((lead?.state ?? "").trim() || (info?.state ?? "").trim()).toUpperCase();
  const place = [city, dialerStateName(stateCode)].filter(Boolean).join(", ");
  const theirTime = leadLocalTime(stateCode, new Date(now));
  const callbackTheirs = clientCallTime(stateCode, new Date(callbackAt));
  const street = (info?.address ?? "").trim();
  const zip = (lead?.postal_code ?? "").trim() || (info?.zip ?? "").trim();
  // Only the do-not-call and already-a-client flags are used from the call history; the counts never show.
  const history = card.isSuccess ? leadHistoryLine(card.data ?? null) : null;
  // The person's own age and birth date (lead card data, Sam 12-19). Never how old the lead is.
  const dobIso = clientBirthDate(lead?.date_of_birth) ?? clientBirthDate(info?.date_of_birth);
  const fileAge = typeof info?.age === "number" && info.age >= 18 && info.age <= 115 ? info.age : null;
  const age = leadAge(dobIso ?? undefined) ?? fileAge;
  const born = birthDateLabel(dobIso);
  // Shown beside the script's fill-ins ([Client Name], (Agent name) ...); the script's own words never change.
  const scriptFills = useMemo(() => ({
    client: nameCase(lead?.first_name) || undefined,
    name: [nameCase(lead?.first_name), nameCase(lead?.last_name)].filter(Boolean).join(" ") || undefined,
    agent: agentName.trim() || undefined,
    state: dialerStateName(stateCode) || undefined,
    address: street || undefined,
  }), [lead?.first_name, lead?.last_name, agentName, stateCode, street]);
  // Every past conversation combined (Sam 12-11); the newest call alone while the server is on the older card.
  const knownChips = useMemo(() => insightChips(card.data?.profile ?? card.data?.insight ?? null), [card.data]);
  const knownFacts = useMemo(() => profileFacts(card.data?.profile ?? null), [card.data]);
  const knownNotes = useMemo(() => profileNotes(card.data?.profile ?? null), [card.data]);
  const askHelper = async (h: Helper) => {
    if (!validMergeCall(callKey) || mergeLock.current || asking) return;
    mergeLock.current = true; setMergeBusy(true);
    try {
    const { data, error } = await db.rpc("galaxy_dialer_merge_ask", { p_agent: h.agent_id, p_lead_first: firstName || null, p_lead_state: stateCode || null });
    const id = error ? undefined : (data as { ok?: boolean; id?: string } | null)?.id;
    if (!validMergeCall(callKey)) { if (id) void db.rpc("galaxy_dialer_merge_cancel",{p_id:id}); return; }
    if (!id) { setAsking({id:"",helper:h,at:Date.now(),call:callKey!,result:"expired"}); return; }
    setAsking({ id, helper: h, at: Date.now(), call: callKey! });
    } catch { setSendFailed(true); }
    finally { mergeLock.current = false; setMergeBusy(false); }
  };
  const cancelAsk = (a: { id: string; result?: string } | null) => { if (a && !a.result) void db.rpc("galaxy_dialer_merge_cancel", { p_id: a.id }); };
  const ringNow = () => { if (!asking || !validMergeCall(asking.call)) return; cancelAsk(asking); bringIn(asking.helper); setAsking(null); };
  const stopAsking = () => { cancelAsk(asking); setAsking(null); };
  const bringInRef = useRef(bringIn);
  bringInRef.current = bringIn;
  const askingRef = useRef(asking);
  askingRef.current = asking;
  // Watch the open ask: Join rings them in, Can't now or no answer says so.
  useEffect(() => {
    if (!asking || asking.result) return;
    let stop = false;
    const t = window.setInterval(() => {
      void db.rpc("galaxy_dialer_merge_status", { p_id: asking.id }).then(({ data }) => {
        if (stop) return;
        const st = (data as { status?: string } | null)?.status;
        if (st === "joining") { if (!validMergeCall(asking.call)) return; stop = true; bringInRef.current(asking.helper); setAsking(null); }
        else if (st === "declined" || st === "expired" || st === "cancelled" || st === "gone") {
          stop = true;
          setAsking((a) => (a?.id === asking.id ? { ...a, result: st === "declined" ? "declined" : "expired" } : a));
        }
      });
    }, 1500);
    return () => { stop = true; window.clearInterval(t); };
  }, [asking]);
  // A new call, or this one over: an open ask goes away.
  useEffect(() => {
    if (view === "incall" && (!askingRef.current || askingRef.current.call === callKey)) return;
    cancelAsk(askingRef.current);
    setAsking(null);
  }, [view, callKey]);
  // Personalization is limited to separately opened objection cards.
  const scriptLead = useMemo(() => (lead ? { ...lead, city: city || lead.city, state: stateCode || lead.state } : lead), [lead, city, stateCode]);
  const past = useMemo(() => pastObjections(card.data ?? null, objections), [card.data, objections]);
  const heard = useMemo(() => {
    const seen = new Set(past.map((o) => o.id));
    return heardObjections(notes, objections).filter((o) => !seen.has(o.id));
  }, [notes, objections, past]);

  const scriptPanel = (
    <aside className="gcs__script" aria-label="Call script">
      {(past.length > 0 || heard.length > 0) && !opened ? (
        <div className="gcs__heard" role="status">
          {past.length > 0 ? (
            <p>
              <b>Stopped an earlier call</b>
              {past.map((o) => (
                <button key={o.id} type="button" onClick={() => openPushback(o.id)}>{objectionLabel(o.title)}</button>
              ))}
            </p>
          ) : null}
          {heard.length > 0 ? (
            <p>
              <b>In your notes</b>
              {heard.map((o) => (
                <button key={o.id} type="button" onClick={() => openPushback(o.id)}>{objectionLabel(o.title)}</button>
              ))}
            </p>
          ) : null}
        </div>
      ) : null}
      {steps.length > 1 ? (
        <div className="gcs__steps" role="tablist" aria-label="Script steps" ref={stepsRef}>
          {steps.map((s, i) => (
            <button key={s.key} type="button" role="tab" aria-selected={i === step} className={i === step ? "is-on" : i < step ? "is-done" : ""} onClick={() => goStep(i)}>
              <i aria-hidden>{i + 1}</i>{s.short}
            </button>
          ))}
        </div>
      ) : null}
      <div className="gcs__scriptbody" role="tabpanel" ref={scriptBodyRef}>
        {scripts.isLoading ? <p className="gcs__muted">Loading the script.</p> : null}
        {scripts.isError || (scripts.isSuccess && !mainScript) ? <p className="gcs__muted">The approved script did not load. Your call is not affected.</p> : null}
        {opened ? (
          <div className="gcs__rebuttal">
            <p className="gcs__rebuttalhead">They said<b>{objectionLabel(opened.title)}</b></p>
            <GalaxyScriptView text={fillScript(opened.body, scriptLead, agentName)} fills={scriptFills} />
            <button type="button" className="gcs__btn gcs__btn--ghost gcs__btn--small" onClick={() => setOpenObjection(null)}>
              <ArrowLeft className="size-4" aria-hidden />Back to {current && steps.length > 1 ? current.short.toLowerCase() : "the script"}
            </button>
          </div>
        ) : showAll ? (
          <div className="gcs__rebuttal">
            <p className="gcs__rebuttalhead">Every objection<b>What did they say?</b></p>
            <div className="gcs__chips gcs__chips--list">
              {objections.map((o) => (
                <button key={o.id} type="button" className={hereIds.has(o.id) ? "is-here" : ""} onClick={() => openPushback(o.id)}>{objectionLabel(o.title)}</button>
              ))}
            </div>
            <button type="button" className="gcs__btn gcs__btn--ghost gcs__btn--small" onClick={() => setShowAll(false)}>
              <ArrowLeft className="size-4" aria-hidden />Back to {current && steps.length > 1 ? current.short.toLowerCase() : "the script"}
            </button>
          </div>
        ) : current ? (
          <>
            {steps.length > 1 ? (
              <h3 className="gcs__steptitle">
                Step {step + 1} of {steps.length}
                <span className="gcs__stepbar" aria-hidden><i style={{ width: `${((step + 1) / steps.length) * 100}%` }} /></span>
              </h3>
            ) : null}
            <GalaxyScriptView text={current.text} title={current.title} fills={scriptFills} steps={stepNames} current={step} onJump={goStep} />
            {steps.length > 1 ? (
              <div className="gcs__stepnav">
                <button type="button" disabled={step === 0} onClick={() => goStep(step - 1)}><ArrowLeft className="size-4" aria-hidden />Back</button>
                <span className="gcs__stepkeys" aria-hidden><kbd>←</kbd><kbd>→</kbd></span>
                {step < steps.length - 1 ? (
                  <button type="button" className="is-next" onClick={() => goStep(step + 1)}>Next: {steps[step + 1].short}<ArrowRight className="size-4" aria-hidden /></button>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>
      {objections.length > 0 ? (
        <div className="gcs__pushback">
          <b>{found ? (found.length > 0 ? `${found.length} ${found.length === 1 ? "match" : "matches"}` : "No match. Try another word.") : here.length > 0 ? "If they push back here" : "If they push back"}</b>
          <label className="gcs__find">
            <Search className="size-4" aria-hidden />
            <input
              value={find}
              onChange={(e) => setFind(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter" && found && found[0]) openPushback(found[0].id); if (e.key === "Escape") setFind(""); }}
              placeholder="Type what they said: price, spouse, think about it"
              aria-label="Find a pushback line"
            />
            {find ? <button type="button" onClick={() => setFind("")} aria-label="Clear search"><X className="size-4" aria-hidden /></button> : null}
          </label>
          <div className="gcs__chips">
            {(found ?? (here.length > 0 ? here : objections)).map((o) => (
              <button
                key={o.id}
                type="button"
                className={`${hereIds.has(o.id) ? "is-here" : ""}${found ? " is-found" : ""}${openObjection === o.id ? " is-open" : ""}`}
                aria-pressed={openObjection === o.id}
                onClick={() => (openObjection === o.id ? setOpenObjection(null) : openPushback(o.id))}
              >
                {objectionLabel(o.title)}
              </button>
            ))}
            {!found && here.length > 0 && objections.length > here.length ? (
              <button type="button" className={`gcs__chips-all${showAll ? " is-open" : ""}`} aria-pressed={showAll} onClick={() => { setOpenObjection(null); setShowAll(!showAll); toTop(); }}>
                All {objections.length}
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </aside>
  );

  const breakToggle = (
    <label className="gcs__break">
      <input type="checkbox" checked={breakAfter} onChange={(e) => {
        if (e.target.checked && pos) setPosRunning(false);
        if (e.target.checked && assignedHere) useAssignedDialQueue.getState().pause();
        useDialerEngine.getState().markManualControl(e.target.checked);
        setBreakAfter(e.target.checked);
      }} />
      <Coffee className="size-4" aria-hidden />Pause after this call
    </label>
  );

  const soldPanel = (
    <DialerSoldDeals
      fresh={sold}
      autoOpenKey={soldOpen}
      onAutoOpened={() => setSoldOpen(null)}
      onDone={(key) => setSold((list) => list.filter((x) => x.key !== key))}
      compact={compact}
    />
  );

  const recentFlash = runFlashText && now - runFlashText.at < 7000 ? runFlashText.text : null;
  const runScore = <GalaxyRunScore totals={totals} flash={recentFlash} />;

  let body: JSX.Element;
  if (view === "connecting") {
    body = (
      <div className="gcs__center">
        <div className="gcs__ring gcs__ring--spin" aria-hidden><Loader2 className="size-10 animate-spin" /></div>
        <h2 className="gcs__headline">Connecting your line</h2>
        <p className="gcs__sub">Signing you in and plugging in your headset. If Chrome asks for the microphone, press Allow.</p>
        {slowConnect ? (
          <div className="gcs__row" role="alert">
            <p className="gcs__sub">This is taking longer than it should.</p>
            <button type="button" className="gcs__btn gcs__btn--ghost" onClick={onRestart}>Try again</button>
          </div>
        ) : null}
      </div>
    );
  } else if (view === "paused") {
    body = (
      <div className="gcs__center">
        {savedOutcome ? <p className="gcs__chip gcs__chip--ok">Saved: {savedOutcome.label}</p> : null}
        {pos ? <>
          <h2 className="gcs__headline">POS · Policyholders</h2>
          <p className="gcs__sub" role="status">{callFirst.isError ? "Could not load policyholders." : callFirst.isLoading ? "Checking policyholders…" : nextPos || dialPending ? posRunning ? "Auto-dial on" : "Paused" : "Waiting for eligible policyholders."}</p>
          <button type="button" className="gcs__btn gcs__btn--go" disabled={!posRunning && (dialPending || !nextPos || callFirst.isError)}
            onClick={() => { if (!posRunning) setDialingTo(null); setPosRunning(!posRunning); }}>
            {posRunning ? "Pause POS" : "Start POS auto-dial"}
          </button>
        </> : <>
        <h2 className="gcs__headline">{hasTakenCall ? "Paused." : "You're in."}<span>Ready when you are.</span></h2>
        <p className="gcs__sub">Calls reach you one at a time. The moment someone answers, their name is on this screen.</p>
        {runScore}
        {leadsNote ? <p className={leadsNote.empty ? "gcs__leads gcs__leads--empty" : "gcs__leads"} role="status">{leadsNote.text}</p> : null}
        <button type="button" className="gcs__btn gcs__btn--go" onClick={startCalling} disabled={assignedHere && (assigned?.enabled || assignedWork.active)}><PhoneCall className="size-6" aria-hidden />{assignedHere ? "Resume assigned leads" : "Start calling"}</button>
        </>}
        {callFirstBlock}
        {dialPending ? <p className="gcs__chip gcs__chip--ok" role="status"><Loader2 className="mr-1 inline size-4 animate-spin" aria-hidden />Calling {dialingTo?.label}</p> : null}
        {dialAlert ? <p className="gcs__leads gcs__leads--empty" role="alert">{dialAlert}</p> : null}
        {dialMissed && !dialAlert ? <p className="gcs__leads gcs__leads--empty" role="alert">That call did not start. It may be outside calling hours in their state, or on the dialer's do-not-call list.</p> : null}
        {!assignedHere && !pos ? <GalaxyDialPad key={session.login} login={session.login} onDial={dialNumber} dialing={dialPending} now={now} /> : null}
      </div>
    );
  } else if (view === "ready") {
    body = (
      <div className="gcs__center">
        {savedOutcome && now - savedOutcome.at < 12_000 ? <p className="gcs__chip gcs__chip--ok">Saved: {savedOutcome.label}</p> : null}
        <div className={leadsNote?.empty ? "gcs__ring" : "gcs__ring gcs__ring--pulse"} aria-hidden><Phone className="size-10" /></div>
        {/* Sam, 2026-12-09: "im on 1 min still not 1 call". The campaign was empty and this screen kept saying it was dialing. */}
        <h2 className="gcs__headline">{leadsNote?.empty ? leadsNote.heading ?? "Nothing to dial" : "Dialing for you"}</h2>
        {leadsNote?.empty
          ? <p className="gcs__leads gcs__leads--empty" role="alert">{leadsNote.text}</p>
          : <p className="gcs__sub">Keep your headset on. You can use the portal while the dialer runs.</p>}
        {leadsNote && !leadsNote.empty ? <p className="gcs__leads" role="status">{leadsNote.text}</p> : null}
        <p className="gcs__clock" aria-label="Time waiting">{formatCallClock(waitedSec)}</p>
        {runScore}
        {callFirstBlock}
        <div className="gcs__row">
          <button type="button" className="gcs__btn gcs__btn--ghost" onClick={pauseCalling}><Pause className="size-5" aria-hidden />Pause</button>
          <Link to="/dashboard/agent-pipeline" className="gcs__btn gcs__btn--ghost">My Pipeline · keep dialing</Link>
          <Link to="/dashboard/recordings" className="gcs__btn gcs__btn--ghost">My calls</Link>
          <button type="button" className="gcs__btn gcs__btn--ghost" onClick={pauseCalling}><Phone className="size-5" aria-hidden />Pause to dial manually</button>
        </div>
      </div>
    );
  } else if (view === "incall") {
    body = (
      <div className={hideScript ? "gcs__call gcs__call--focus" : "gcs__call"}>
        <div className="gcs__person">
          <div className="gcs__personscroll">
            <p className="gcs__live"><i aria-hidden />On the line<button type="button" className="gcs__toggle-script" aria-expanded={!hideScript} onClick={toggleScript}>{hideScript ? "Show script" : "Hide script"}</button><span className="gcs__timer" aria-label="Call length">{formatCallClock(callSec)}</span></p>
            <h2 className="gcs__name">{displayName}</h2>
            {lead?.phone_number ? <p className="gcs__number" aria-label="Their number">{formatPhoneDisplay(lead.phone_number)}</p> : null}
            {/* No call count, last result or lead age on the agent's card (Sam 12-10 and again 12-19: it makes agents write
                the lead off before they speak). The do-not-call and already-a-client warnings below still show. */}
            {history?.flag ? (
              <p className={`gcs__flag gcs__flag--${history.flag.kind}`} role="alert">
                <b>{history.flag.kind === "dnc" ? "Do not call" : "Already a client"}</b>{history.flag.text}
              </p>
            ) : null}
            {lead || info ? (
              <dl className="gcs__tiles" aria-label="About this person">
                <div className="gcs__tile"><dt>Age</dt><dd><strong className="text-3xl tabular-nums">{age ?? "—"}</strong></dd></div>
                <div className="gcs__tile"><dt>Date of birth</dt><dd className="gcs__tile-small">{born ?? "Not on file"}</dd></div>
                {theirTime ? <div className="gcs__tile"><dt>Their time</dt><dd>{theirTime}</dd></div> : null}
                {info?.email ? <div className="gcs__tile gcs__tile--wide"><dt>Email</dt><dd className="gcs__tile-small">{info.email}</dd></div> : null}
                {street || place || zip ? (
                  <div className="gcs__tile gcs__tile--wide">
                    <dt>{street ? "Address" : "Location"}</dt>
                    <dd className="gcs__tile-small">
                      {street || [place, zip].filter(Boolean).join(" ")}
                      {street && (place || zip) ? <small>{[place, zip].filter(Boolean).join(" ")}</small> : null}
                    </dd>
                  </div>
                ) : null}
              </dl>
            ) : null}
            {context ? (
              <section className="gcs__known" aria-label="Lead information">
                <b>Lead information</b>
                <p>{context}</p>
              </section>
            ) : null}
            {knownChips.length || knownFacts.length || knownNotes.length || card.data?.insight?.summary ? (
              <section className="gcs__known" aria-label="What we know about them">
                <b>What we know about them</b>
                {knownFacts.length ? (
                  <dl className="gcs__known-facts">
                    {knownFacts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}
                  </dl>
                ) : null}
                {knownNotes.length
                  ? knownNotes.map((n, i) => <p key={`${i}-${n.when}`}>{n.when ? <small>{n.when}</small> : null}{n.text}</p>)
                  : card.data?.insight?.summary ? <p>{card.data.insight.summary}</p> : null}
                {knownChips.length ? <ul>{knownChips.map((c) => <li key={c}>{c}</li>)}</ul> : null}
              </section>
            ) : null}
            {assignedUser && assignedWork.confirmedItem && (
              <LeadCapture key={assignedWork.confirmedItem} item={assignedWork.confirmedItem} actor={assignedUser} onDetails={data => { captured.current = {item:assignedWork.confirmedItem!,data}; }} />
            )}
            <label className="gcs__notes">
              <span>Call notes</span>
              <textarea value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} maxLength={600} rows={3} placeholder="Add details you learned on this call." />
            </label>
          </div>
          {helpOpen ? (
            <GalaxyBringIn
              helper={helper} onBringIn={(h) => void askHelper(h)} onDrop={dropHelper} onHandOff={handOff} onClose={() => setHelpOpen(false)}
              busy={mergeBusy}
              onConfirmJoined={() => setHelper(h => h ? {...h,confirmed:true} : h)}
              asking={asking ? { name: asking.helper.name, left: Math.max(0, 60 - Math.floor((now - asking.at) / 1000)), result: asking.result } : null}
              onRingNow={ringNow} onStopAsking={stopAsking}
            />
          ) : null}
          <div className="gcs__row">
            <button type="button" className="gcs__btn gcs__btn--hang" onClick={hangUp}><PhoneOff className="size-6" aria-hidden />Hang up</button>
            {galaxyPhone ? <MuteButton /> : null}
            <button type="button" className="gcs__btn gcs__btn--help" onClick={() => setHelpOpen((v) => !v)} aria-expanded={helpOpen}>
              <UserPlus className="size-5" aria-hidden />{helper ? helper.name.split(" ")[0] : "Bring in help"}
            </button>
            <button type="button" className={onHold ? "gcs__btn gcs__btn--hold is-on" : "gcs__btn gcs__btn--hold"} aria-pressed={onHold}
              onClick={() => { const next = !onHold; setHeldFor(next ? callKey ?? null : null); void send({ fn: next ? "hold" : "take_back" }); }}>
              {onHold ? <CirclePlay className="size-5" aria-hidden /> : <CirclePause className="size-5" aria-hidden />}{onHold ? "Take back" : "Hold"}
            </button>
            {/* One tap ends a voicemail or a ring-out and saves it, so the next call comes sooner (12-10: wrap-up was up to 64% of an agent's time). */}
            <button type="button" className="gcs__btn gcs__btn--quick" onClick={() => quickOutcome("A")}><Voicemail className="size-4" aria-hidden />Voicemail, next</button>
            <button type="button" className="gcs__btn gcs__btn--quick" onClick={() => quickOutcome("N")}><PhoneMissed className="size-4" aria-hidden />No answer, next</button>
            {onHold ? <p className="gcs__helper gcs__helper--hold"><i aria-hidden />On hold. They cannot hear you.</p> : null}
            {muted ? <p className="gcs__helper gcs__helper--muted"><i aria-hidden />You are muted. They cannot hear you.</p> : null}
            {helper && !helpOpen ? <p className="gcs__helper"><i aria-hidden />{helper.name} {helper.confirmed ? "is on with you" : "· ring requested"}</p> : null}
            {asking && !helpOpen ? <p className="gcs__helper"><i aria-hidden />{asking.result === "declined" ? `${asking.helper.name.split(" ")[0]} can't join right now` : asking.result ? `${asking.helper.name.split(" ")[0]} did not answer on the site` : `Asking ${asking.helper.name.split(" ")[0]} to join`}</p> : null}
            {breakToggle}
          </div>
        </div>
        {!hideScript && scriptPanel}
      </div>
    );
  } else if (view === "wrap") {
    const theyLeft = state?.status === "dead";
    body = (
      <div className="gcs__wrap">
        <h2 className="gcs__headline gcs__headline--wrap">{theyLeft ? "They hung up." : "Call ended."}<span>How did it go{firstName ? ` with ${firstName}` : ""}?</span></h2>
        {unsaved ? <p className="gcs__chip gcs__chip--warn" role="alert"><TriangleAlert className="size-4" aria-hidden />That did not save. Tap the outcome again.</p> : null}
        <div className="gcs__outcomes">
          {CALL_OUTCOMES.map((o) => (
            <button
              key={o.code}
              type="button"
              className={`gcs__outcome gcs__outcome--${o.tone}${callbackOpen && o.needsTime ? " is-open" : ""}`}
              onClick={() => (o.needsTime ? setCallbackOpen((v) => !v) : o.code === "SALE" && soldNeedsCheck(talkSec) ? setCheckSold(callKey) : chooseOutcome(o))}
            >
              {outcomeHasKey(o) ? <kbd className="gcs__key" aria-hidden>{CALL_OUTCOMES.indexOf(o) + 1}</kbd> : null}<b>{o.label}</b><span>{o.hint}</span>
            </button>
          ))}
        </div>
        {checkSold && checkSold === callKey ? (
          <div className="gcs__soldcheck" role="alertdialog" aria-label="Check the sale">
            <p><b>That call lasted {formatCallClock(talkSec ?? 0)}.</b> Did {nameCase(firstName) || "they"} really buy?</p>
            <div className="gcs__row">
              <button type="button" className="gcs__btn gcs__btn--go gcs__btn--small gcs-sold__post" onClick={() => { setCheckSold(null); chooseOutcome(CALL_OUTCOMES.find((o) => o.code === "SALE")!); }}>Yes, it sold</button>
              <button type="button" className="gcs__btn gcs__btn--ghost gcs__btn--small" onClick={() => setCheckSold(null)}>No, pick again</button>
            </div>
          </div>
        ) : null}
        {callbackOpen ? (
          <div className="gcs__callback">
            <label><span>Call them back on</span><input type="datetime-local" value={callbackAt} min={localInputNow()} onChange={(e) => setCallbackAt(e.target.value)} />
              {callbackTheirs ? <small role={callbackTheirs.ok ? undefined : "alert"} data-testid="client-call-time">{clientCallTimeText(callbackTheirs)}</small> : null}</label>
            <button type="button" className="gcs__btn gcs__btn--go gcs__btn--small" disabled={!(Date.parse(callbackAt) > Date.now()) || callbackTheirs?.ok === false} onClick={() => chooseOutcome(CALL_OUTCOMES.find((o) => o.needsTime)!, new Date(callbackAt))}>Save call back</button>
          </div>
        ) : null}
        {runScore}
        <div className="gcs__row">{breakToggle}</div>
      </div>
    );
  } else if (view === "problem") {
    body = (
      <div className="gcs__center" role="alert">
        <h2 className="gcs__headline">This session closed.</h2>
        <p className="gcs__sub">{notice ?? "The dialer ended this session."}</p>
        <button type="button" className="gcs__btn gcs__btn--go" onClick={onRestart}><PhoneCall className="size-6" aria-hidden />Start again</button>
        <GalaxyDialPad key={session.login} login={session.login} historyOnly onDial={dialNumber} dialing={false} now={now} />
      </div>
    );
  } else {
    body = (
      <div className="gcs__center">
        <h2 className="gcs__headline">Session ended.</h2>
        <p className="gcs__sub">You are signed out of the dialer.</p>
        <button type="button" className="gcs__btn gcs__btn--go" onClick={onRestart}><PhoneCall className="size-6" aria-hidden />Start again</button>
        <GalaxyDialPad key={session.login} login={session.login} historyOnly onDial={dialNumber} dialing={false} now={now} />
      </div>
    );
  }

  if (compact) {
    const open = onOpen ? (
      <button type="button" className="gcs__mini-btn gcs__mini-btn--open" onClick={onOpen}>
        <ArrowUpRight className="size-4" aria-hidden />{view === "incall" ? "Open call" : view === "wrap" ? "Save outcome" : "Open dialer"}
      </button>
    ) : null;
    let line: JSX.Element;
    if (view === "incall") {
      line = (
        <>
          <p className="gcs__mini-line"><i className="gcs__mini-dot" aria-hidden /><span>On the line</span><b>{displayName}</b>{lead?.phone_number ? <span className="gcs__mini-number">{formatPhoneDisplay(lead.phone_number)}</span> : null}<span className="gcs__timer">{formatCallClock(callSec)}</span></p>
          {onHold ? <p className="gcs__mini-note">On hold. They cannot hear you.</p> : null}
          {muted ? <p className="gcs__mini-note gcs__mini-note--warn">You are muted. They cannot hear you.</p> : null}
          {helper ? <p className="gcs__mini-note">{helper.name} {helper.confirmed ? "is on with you." : "· ring requested."}</p> : null}
          {asking && !asking.result ? <p className="gcs__mini-note">Asking {asking.helper.name.split(" ")[0]} to join. Their phone rings when they tap Join.</p> : null}
          <div className="gcs__mini-row">
            <button type="button" className="gcs__mini-btn gcs__mini-btn--hang" onClick={hangUp}><PhoneOff className="size-4" aria-hidden />Hang up</button>
            {galaxyPhone ? <MuteButton compact /> : null}
            <button type="button" className={onHold ? "gcs__mini-btn is-on" : "gcs__mini-btn"} aria-pressed={onHold}
              onClick={() => { const next = !onHold; setHeldFor(next ? callKey ?? null : null); void send({ fn: next ? "hold" : "take_back" }); }}>
              {onHold ? <CirclePlay className="size-4" aria-hidden /> : <CirclePause className="size-4" aria-hidden />}{onHold ? "Take back" : "Hold"}
            </button>
            {open}
          </div>
        </>
      );
    } else if (view === "wrap") {
      line = (
        <>
          <p className="gcs__mini-line"><span>{state?.status === "dead" ? "They hung up." : "Call ended."}</span><b>Save how it went{firstName ? ` with ${firstName}` : ""}.</b></p>
          <p className="gcs__mini-note">Your next call waits until the outcome is saved.</p>
          <div className="gcs__mini-row">{open}</div>
        </>
      );
    } else if (view === "ready") {
      line = (
        <>
          <p className="gcs__mini-line"><i className="gcs__mini-dot gcs__mini-dot--wait" aria-hidden /><span>{leadsNote?.empty ? leadsNote.heading ?? "Nothing to dial" : "Dialer stays on"}</span><span className="gcs__timer" aria-label="Time waiting">{formatCallClock(waitedSec)}</span></p>
          <p className="gcs__mini-note">{leadsNote?.empty ? leadsNote.text : "Keep working here. The next answered call comes through this bar."}</p>
          <div className="gcs__mini-row">
            <button type="button" className="gcs__mini-btn" onClick={pauseCalling}><Pause className="size-4" aria-hidden />Pause</button>
            {open}
          </div>
        </>
      );
    } else if (view === "paused") {
      line = (
        <>
          <p className="gcs__mini-line"><span>Dialer paused</span>{savedOutcome && now - savedOutcome.at < 12_000 ? <b>Saved: {savedOutcome.label}</b> : null}</p>
          <div className="gcs__mini-row">
            {!pos || assignedHere ? <button type="button" className="gcs__mini-btn gcs__mini-btn--go" onClick={startCalling} disabled={assignedHere && (assigned?.enabled || assignedWork.active)}><PhoneCall className="size-4" aria-hidden />{assignedHere ? "Resume assigned leads" : "Start calling"}</button> : null}
            {open}
          </div>
        </>
      );
    } else if (view === "connecting") {
      line = (
        <>
          <p className="gcs__mini-line"><Loader2 className="size-4 animate-spin" aria-hidden /><span>Connecting your line</span></p>
          <div className="gcs__mini-row">{open}</div>
        </>
      );
    } else {
      line = (
        <>
          <p className="gcs__mini-line"><span>Dialer session ended</span></p>
          <div className="gcs__mini-row">{open}</div>
        </>
      );
    }
    return (
      <div className={`gcs gcs--compact gcs--${view}${folded ? " gcs--folded" : ""}`} data-view={view} role="region" aria-label="Your dialer line" aria-live="polite">
        <button type="button" className="gcs__mini-fold" onClick={() => setFolded((f) => !f)} aria-expanded={!folded} aria-label={folded ? "Show the dialer bar" : "Make the dialer bar smaller"}>
          {folded ? <ChevronUp className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
        </button>
        {sendFailed ? <p className="gcs__mini-note gcs__mini-note--warn" role="alert">That did not reach the dialer. Press it again.</p> : null}
        {view !== "ended" && view !== "problem" ? <PhoneStrip compact onRing={ringPhone} onRestart={onRestart} /> : null}
        {assignedHere ? <p className="gcs__mini-note">Assigned leads · {assigned?.items.length} remaining. Open dialer to continue.</p> : null}
        {line}
        {soldPanel}
      </div>
    );
  }

  const assignedBanner = assigned ? (
    <div className="flex flex-wrap items-center gap-2 border-y border-border bg-muted/20 px-3 py-2 text-sm" role="status">
      <b>Assigned leads · {assigned.total - assigned.items.length}/{assigned.total} completed</b>
      <span className="min-w-0 flex-1">{assigned.message || (!assigned.items.length ? "Queue complete" : assigned.enabled ? (assignedWork.active ? "Working this lead" : "Ready for the next lead") : "Queue paused")}</span>
      {assignedWork.retryable ? <button className="gcs__mini-btn" onClick={assignedWork.retryResult}>Retry result sync</button> : null}
      {assignedHere && rawStatus === "ready" && !assignedWork.active ? <button className="gcs__mini-btn" onClick={() => {
        setKeepDialing(false); setPending({to:"paused",at:Date.now()}); void send({fn:"pause"});
      }}>Switch to assigned leads</button> : null}
      {assignedHere && assigned.enabled ? <button className="gcs__mini-btn" onClick={() => useAssignedDialQueue.getState().pause()}>Pause queue</button> : null}
      {assignedHere && !assigned.enabled && !assignedWork.active ? <button className="gcs__mini-btn" onClick={() => useAssignedDialQueue.getState().resume()}>Resume queue</button> : null}
      {!onCall && (!assignedWork.active || (assignedWork.failed && !assignedWork.retryable)) ? <button className="gcs__mini-btn" onClick={assignedWork.discard}>Clear queue</button> : null}
      <Link className="gcs__mini-btn" to="/dashboard/my-leads" onClick={() => useAssignedDialQueue.getState().pause()}>My Leads</Link>
    </div>
  ) : null;
  const showFoot = view !== "ended" && view !== "problem";
  return (
    <div className={`gcs gcs--${view}${engineShown ? " gcs--aside" : ""}`} data-view={view}>
      {engineShown ? (
        <button type="button" className="gcs__back" onClick={onToggleEngine}>Back to the Galaxy screen</button>
      ) : (
        <>
          {notice && view !== "problem" ? <p className="gcs__notice" role="status"><TriangleAlert className="size-4" aria-hidden />{notice}</p> : null}
          {sendFailed ? <p className="gcs__notice" role="alert"><TriangleAlert className="size-4" aria-hidden />That did not reach the dialer. Check your connection and press it again.</p> : null}
          {feed.stale ? <p className="gcs__notice" role="status"><TriangleAlert className="size-4" aria-hidden />This screen is catching up. Your call is not affected.</p> : null}
          {view !== "ended" && view !== "problem" ? <PhoneStrip compact={false} onRing={ringPhone} onRestart={onRestart} /> : null}
          {assignedBanner}
          {soldPanel}
          <div className="gcs__body">{body}</div>
          {/* Phones (Sam 12-10): the call screen scrolls as one column there, so the Hang up in the call card scrolls away
              while the agent reads the script. This bar sits outside the scroll, above the footer, for the whole call. */}
          {view === "incall" ? (
            <div className="gcs__dock" role="group" aria-label="Call controls">
              <button type="button" className="gcs__mini-btn gcs__mini-btn--hang" onClick={hangUp}><PhoneOff className="size-4" aria-hidden />Hang up</button>
              {galaxyPhone ? <MuteButton compact /> : null}
            </div>
          ) : null}
          {showFoot ? (
            <footer className="gcs__foot">
              <span className="gcs__footgap" />
              {onHeadset ? <button type="button" onClick={onHeadset}><Headphones className="size-3.5" aria-hidden />Headset</button> : null}
              <button type="button" onClick={onToggleEngine}><Settings2 className="size-3.5" aria-hidden />More controls</button>
              <button type="button" onClick={endSession} disabled={view === "incall"} title={view === "incall" ? "Hang up first" : undefined}><LogOut className="size-3.5" aria-hidden />End session</button>
            </footer>
          ) : null}
        </>
      )}
    </div>
  );
}
