import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Coffee, Loader2, LogOut, Pause, Phone, PhoneCall, PhoneOff, Settings2, TriangleAlert } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { useDialerState } from "@/hooks/useDialerState";
import {
  CALL_OUTCOMES,
  PENDING_MS,
  callView,
  fillScript,
  formatCallClock,
  leadAge,
  leadName,
  plainAlert,
  scriptForScreen,
  sendDialerCommand,
  type CallOutcome,
  type DialerCommand,
  type PendingMove,
} from "@/lib/galaxyDialer";
import { formatPhoneDisplay } from "@/lib/phone";

type Props = {
  session: { login: string; pass: string };
  agentName: string;
  /** Start over from the Start button (new sign-in). */
  onRestart: () => void;
  /** Show or hide the dialer's own page underneath (transfers, keypad). */
  engineShown: boolean;
  onToggleEngine: () => void;
};

type ScriptRow = { id: string; title: string; body: string; category: string };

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
export function GalaxyCallScreen({ session, agentName, onRestart, engineShown, onToggleEngine }: Props) {
  const feed = useDialerState(session.login, true);
  const now = useNow();
  const [pending, setPending] = useState<PendingMove | null>(null);
  const [baseline, setBaseline] = useState<string | null | undefined>(undefined);
  const [startedAt] = useState(() => Date.now());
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
  const [callsTaken, setCallsTaken] = useState(0);
  const [tab, setTab] = useState<"script" | "objections">("script");
  const hungUpFor = useRef<string | null>(null);
  const notesFor = useRef<string | null>(null);
  const countedFor = useRef<string | null>(null);

  // The row as it stood when this session began. Until it changes, it describes an earlier session.
  useEffect(() => {
    if (baseline === undefined && feed.loaded) setBaseline(feed.state?.updated_at ?? null);
  }, [baseline, feed.loaded, feed.state]);

  const state = feed.state;
  const view = baseline === undefined ? "connecting" : callView(state, pending, now, baseline, feed.statusSeenAt);
  const lead = state?.lead ?? null;
  const callKey = state?.lead_id ? `${state.lead_id}|${state.call_started_at ?? ""}` : null;

  const send = useCallback(async (cmd: DialerCommand) => {
    const ok = await sendDialerCommand(session, cmd);
    setSendFailed(!ok);
    return ok;
  }, [session]);

  // A new person on the line: start their notes from what is already on file, count the call.
  useEffect(() => {
    if (!callKey || state?.status !== "incall") return;
    if (notesFor.current !== callKey) {
      notesFor.current = callKey;
      setNotes(lead?.comments ?? "");
      setCallbackOpen(false);
      setCallbackAt(defaultCallbackValue());
      setUnsaved(false);
      setQueued(null);
      setSavedOutcome(null);
    }
    if (countedFor.current !== callKey) {
      countedFor.current = callKey;
      setCallsTaken((n) => n + 1);
    }
  }, [callKey, state?.status, lead?.comments]);

  // They hung up first: end our side so the dialer opens the outcome step. Once per call.
  useEffect(() => {
    if (state?.status === "dead" && callKey && hungUpFor.current !== callKey) {
      hungUpFor.current = callKey;
      void send({ fn: "hangup" });
    }
  }, [state?.status, callKey, send]);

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
    if (!breakAfter) return;
    if (state?.status === "ready" || state?.status === "saved") {
      setBreakAfter(false);
      setPending({ to: "paused", at: Date.now() });
      void send({ fn: "pause" });
    } else if (state?.status === "paused" || state?.status === "offline") {
      setBreakAfter(false);
    }
  }, [breakAfter, state?.status, send]);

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

  const startCalling = () => { setPending({ to: "ready", at: Date.now() }); void send({ fn: "resume" }); };
  const pauseCalling = () => { setPending({ to: "paused", at: Date.now() }); void send({ fn: "pause" }); };
  const hangUp = () => {
    if (callKey) hungUpFor.current = callKey;
    setPending({ to: "wrap", at: Date.now() });
    void send({ fn: "hangup" });
  };
  const saveNotes = () => {
    const text = notes.trim();
    if (state?.status === "incall" && text !== (lead?.comments ?? "").trim()) void send({ fn: "notes", text });
  };
  const chooseOutcome = (outcome: CallOutcome, when?: Date) => {
    setUnsaved(false);
    setSavedOutcome({ label: outcome.label, at: Date.now(), call: callKey });
    setPending({ to: "saved", at: Date.now(), then: breakAfter ? "paused" : "ready" });
    setCallbackOpen(false);
    if (state?.status === "dispo" && Date.now() - feed.statusSeenAt > OUTCOME_SETTLE_MS) {
      void send({ fn: "outcome", code: outcome.code, callbackAt: when, note: notes.trim() || undefined });
    } else {
      setQueued({ outcome, callbackAt: when, call: callKey });
    }
  };
  const endSession = () => {
    setPending({ to: "ended", at: Date.now() });
    void send({ fn: "logout" });
  };

  const notice = plainAlert(state?.alert ?? null);
  const waitedSec = Math.floor((now - feed.statusSeenAt) / 1000);
  const callSec = feed.callSeenAt ? (now - feed.callSeenAt) / 1000 : 0;
  const age = leadAge(lead?.date_of_birth);
  const place = [lead?.city, lead?.state].map((p) => (p ?? "").trim()).filter(Boolean).join(", ");
  const firstName = (lead?.first_name ?? "").trim();
  const sessionSec = (now - startedAt) / 1000;
  const slowConnect = view === "connecting" && sessionSec > 25;

  const scripts = useQuery({
    queryKey: ["galaxy-dialer", "scripts"],
    staleTime: 10 * 60_000,
    queryFn: async (): Promise<ScriptRow[]> => {
      const { data, error } = await supabase.from("sales_scripts").select("id,title,body,category").eq("is_active", true).in("category", ["inbound", "objections"]).order("sort_order").limit(20);
      if (error) throw error;
      return (data ?? []) as ScriptRow[];
    },
  });
  const mainScript = useMemo(() => scripts.data?.find((s) => s.category === "inbound") ?? null, [scripts.data]);
  const objections = useMemo(() => (scripts.data ?? []).filter((s) => s.category === "objections"), [scripts.data]);

  const scriptPanel = (
    <aside className="gcs__script" aria-label="Call script">
      <p className="gcs__first">
        <b>Say this first, every call</b>
        “Hi, is this {firstName || "[their name]"}? This is {agentName || "[your name]"} with Galaxy Financial, and just so you know, this call is recorded for quality.”
      </p>
      <div className="gcs__tabs" role="tablist" aria-label="Script sections">
        <button type="button" role="tab" aria-selected={tab === "script"} className={tab === "script" ? "is-on" : ""} onClick={() => setTab("script")}>Script</button>
        <button type="button" role="tab" aria-selected={tab === "objections"} className={tab === "objections" ? "is-on" : ""} onClick={() => setTab("objections")}>Objections</button>
      </div>
      <div className="gcs__scriptbody" role="tabpanel">
        {scripts.isLoading ? <p className="gcs__muted">Loading the script.</p> : null}
        {scripts.isError ? <p className="gcs__muted">The script did not load. Your call is not affected.</p> : null}
        {tab === "script" && mainScript ? <p className="gcs__scripttext">{fillScript(scriptForScreen(mainScript.body), lead, agentName)}</p> : null}
        {tab === "objections" ? objections.map((o) => (
          <div key={o.id} className="gcs__objection">
            <h4>{o.title.replace(/^Objection\s*[—-]\s*/i, "")}</h4>
            <p className="gcs__scripttext">{fillScript(o.body, lead, agentName)}</p>
          </div>
        )) : null}
      </div>
    </aside>
  );

  const breakToggle = (
    <label className="gcs__break">
      <input type="checkbox" checked={breakAfter} onChange={(e) => setBreakAfter(e.target.checked)} />
      <Coffee className="size-4" aria-hidden />Pause after this call
    </label>
  );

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
        <h2 className="gcs__headline">{callsTaken > 0 ? "Paused." : "You're in."}<span>Ready when you are.</span></h2>
        <p className="gcs__sub">Calls reach you one at a time. The moment someone answers, their name is on this screen.</p>
        <button type="button" className="gcs__btn gcs__btn--go" onClick={startCalling}><PhoneCall className="size-6" aria-hidden />Start calling</button>
      </div>
    );
  } else if (view === "ready") {
    body = (
      <div className="gcs__center">
        {savedOutcome && now - savedOutcome.at < 12_000 ? <p className="gcs__chip gcs__chip--ok">Saved: {savedOutcome.label}</p> : null}
        <div className="gcs__ring gcs__ring--pulse" aria-hidden><Phone className="size-10" /></div>
        <h2 className="gcs__headline">Dialing for you</h2>
        <p className="gcs__sub">Stay on your headset. The next person who answers comes straight to you.</p>
        <p className="gcs__clock" aria-label="Time waiting">{formatCallClock(waitedSec)}</p>
        <button type="button" className="gcs__btn gcs__btn--ghost" onClick={pauseCalling}><Pause className="size-5" aria-hidden />Pause</button>
      </div>
    );
  } else if (view === "incall") {
    body = (
      <div className="gcs__call">
        <div className="gcs__person">
          <p className="gcs__live"><i aria-hidden />On the line<span className="gcs__timer" aria-label="Call length">{formatCallClock(callSec)}</span></p>
          <h2 className="gcs__name">{leadName(lead)}</h2>
          <p className="gcs__facts">
            {place ? <span>{place}</span> : null}
            {age !== null ? <span>{age} years old</span> : null}
            {lead?.phone_number ? <span>{formatPhoneDisplay(lead.phone_number)}</span> : null}
          </p>
          <label className="gcs__notes">
            <span>Notes</span>
            <textarea value={notes} onChange={(e) => setNotes(e.target.value)} onBlur={saveNotes} maxLength={600} rows={4} placeholder="Type what matters. It saves with the call." />
          </label>
          <div className="gcs__row">
            <button type="button" className="gcs__btn gcs__btn--hang" onClick={hangUp}><PhoneOff className="size-6" aria-hidden />Hang up</button>
            {breakToggle}
          </div>
        </div>
        {scriptPanel}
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
              onClick={() => (o.needsTime ? setCallbackOpen((v) => !v) : chooseOutcome(o))}
            >
              <b>{o.label}</b><span>{o.hint}</span>
            </button>
          ))}
        </div>
        {callbackOpen ? (
          <div className="gcs__callback">
            <label><span>Call them back on</span><input type="datetime-local" value={callbackAt} min={defaultCallbackValue().slice(0, 10) + "T00:00"} onChange={(e) => setCallbackAt(e.target.value)} /></label>
            <button type="button" className="gcs__btn gcs__btn--go gcs__btn--small" disabled={!callbackAt || Number.isNaN(Date.parse(callbackAt))} onClick={() => chooseOutcome(CALL_OUTCOMES.find((o) => o.needsTime)!, new Date(callbackAt))}>Save call back</button>
          </div>
        ) : null}
        <div className="gcs__row">{breakToggle}</div>
      </div>
    );
  } else if (view === "problem") {
    body = (
      <div className="gcs__center" role="alert">
        <h2 className="gcs__headline">This session closed.</h2>
        <p className="gcs__sub">{notice ?? "The dialer ended this session."} Nothing was lost.</p>
        <button type="button" className="gcs__btn gcs__btn--go" onClick={onRestart}><PhoneCall className="size-6" aria-hidden />Start again</button>
      </div>
    );
  } else {
    body = (
      <div className="gcs__center">
        <h2 className="gcs__headline">Session ended.</h2>
        <p className="gcs__sub">{callsTaken > 0 ? `${callsTaken} ${callsTaken === 1 ? "call" : "calls"} taken. Every outcome is saved.` : "You are signed out of the dialer."}</p>
        <button type="button" className="gcs__btn gcs__btn--go" onClick={onRestart}><PhoneCall className="size-6" aria-hidden />Start again</button>
      </div>
    );
  }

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
          <div className="gcs__body">{body}</div>
          {showFoot ? (
            <footer className="gcs__foot">
              <span>{callsTaken} {callsTaken === 1 ? "call" : "calls"} this session</span>
              <span className="gcs__footgap" />
              <button type="button" onClick={onToggleEngine}><Settings2 className="size-3.5" aria-hidden />More controls</button>
              <button type="button" onClick={endSession} disabled={view === "incall"} title={view === "incall" ? "Hang up first" : undefined}><LogOut className="size-3.5" aria-hidden />End session</button>
            </footer>
          ) : null}
        </>
      )}
    </div>
  );
}
