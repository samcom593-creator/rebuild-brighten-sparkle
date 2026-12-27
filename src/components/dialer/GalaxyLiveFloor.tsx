import { byActivityToday, dialerStateName, talkToday } from "@/lib/galaxyDialer";
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Ear, Headphones, Loader2, Mic, MicOff, PhoneForwarded, PhoneOff, Search, ShieldAlert, UserPlus, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { HELPERS_KEY, matchHelpers, normalizeHelpers, type HelperRow } from "@/lib/galaxyDialerHelpers";
import {
  dropRep,
  handOffToRep,
  holdingCaller,
  joinCall,
  leaveCall,
  ringRep,
  setListenMuted,
  useGalaxyListen,
  type ListenMode,
  type ListenTarget,
} from "@/lib/galaxyListen";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

/** One seat on the floor (RPC galaxy_dialer_live_floor, migration 20261211150000). */
export type FloorSeat = {
  dialer_user: string;
  name: string;
  status: string | null;
  call_started_at: string | null;
  lead_state: string | null;
  lead_first: string | null;
  lead_city: string | null;
  campaign: string | null;
  calls_today?: number;
  talk_today?: number;
};
type Floor = { can_supervise: boolean; owner: boolean; seats: FloorSeat[] };

export const LIVE_FLOOR_KEY = ["galaxy-dialer", "live-floor"];

/** Whether this person has anyone to supervise (owner, or an upline with seated downline). */
export async function loadCanSupervise(): Promise<boolean> {
  const { data, error } = await client.rpc("galaxy_dialer_can_supervise");
  if (error) return false;
  return data === true;
}

const STATUS_WORD: Record<string, string> = { INCALL: "On a call", QUEUE: "Ringing", DISPO: "Wrapping up", READY: "Waiting for a call", PAUSED: "Paused", CLOSER: "Waiting for a call" };
export function statusWord(s: string | null): string {
  return (s && STATUS_WORD[s.toUpperCase()]) || (s ? s.charAt(0) + s.slice(1).toLowerCase() : "Signed in");
}
export const onCall = (s: FloorSeat) => (s.status ?? "").toUpperCase() === "INCALL";

/** "3:07" since the call started; empty when unknown. */
export function callClock(startedAt: string | null, now: number): string {
  if (!startedAt) return "";
  const secs = Math.max(0, Math.floor((now - new Date(startedAt).getTime()) / 1000));
  return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
}

/** The state the call is in: the lead's state, else the state in the campaign code (GXTXVET -> TX). */
export function callState(s: FloorSeat): string | null {
  if (s.lead_state && /^[A-Za-z]{2}$/.test(s.lead_state)) return s.lead_state.toUpperCase();
  const m = /^GX([A-Z]{2})/.exec(s.campaign ?? "");
  return m && m[1] !== "TE" ? m[1] : null;
}

/**
 * The live floor (Sam, 2026-12-11): who is on a call right now and the state of the lead they are talking to, so the owner
 * (and any upline, for their own downline) can listen in, talk into the call, take it over, or send it to a rep.
 */
export function GalaxyLiveFloor() {
  const listen = useGalaxyListen();
  const [now, setNow] = useState(() => Date.now());
  const [repFor, setRepFor] = useState<ListenTarget | null>(null);
  const [q, setQ] = useState("");
  /** A rep rung into a call the owner is not listening to (the bar below shows Hand off / Drop for it). */
  const [repCall, setRepCall] = useState<ListenTarget | null>(null);
  useEffect(() => { const t = window.setInterval(() => setNow(Date.now()), 1000); return () => window.clearInterval(t); }, []);

  const floor = useQuery({
    queryKey: LIVE_FLOOR_KEY, refetchInterval: 5000, retry: 1,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_dialer_live_floor");
      if (error) throw new Error(error.message);
      return data as Floor;
    },
  });
  const helpers = useQuery({
    queryKey: HELPERS_KEY, staleTime: 60_000, retry: 1, enabled: repFor !== null,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_dialer_helpers");
      if (error) throw new Error(error.message);
      return normalizeHelpers(data as HelperRow[] | null);
    },
  });
  const reps = useMemo(() => matchHelpers((helpers.data ?? []).filter((h) => h.phone), q).slice(0, 10), [helpers.data, q]);

  // Most active today first, so the top of the list is whoever is really calling (Sam 12-17).
  const seats = useMemo(() => [...(floor.data?.seats ?? [])].sort(byActivityToday), [floor.data]);
  const live = seats.filter(onCall);
  const target = (s: FloorSeat): ListenTarget => ({ dialerUser: s.dialer_user, name: s.name, state: callState(s) });
  const busy = listen.status === "starting" || listen.status === "ringing";
  const start = (s: FloorSeat, mode: ListenMode) => { setRepFor(null); void joinCall(target(s), mode); };
  // Leaving after a take over hangs up on the caller: the first tap asks, the second leaves.
  const [sureLeave, setSureLeave] = useState(false);
  useEffect(() => { if (!sureLeave) return; const t = window.setTimeout(() => setSureLeave(false), 5000); return () => window.clearTimeout(t); }, [sureLeave]);
  const leave = () => {
    if (holdingCaller() && !sureLeave) { setSureLeave(true); return; }
    setSureLeave(false);
    leaveCall();
  };

  return (
    <div className="glf">
      {listen.status !== "off" && listen.target ? (
        <div className={`glf__bar glf__bar--${listen.status}`} role="status">
          <span className="glf__bar-who">
            {listen.status === "on" ? <i aria-hidden /> : <Loader2 className="size-4 animate-spin" aria-hidden />}
            {listen.status === "failed" ? "Could not join" : listen.status === "on" ? (listen.mode === "takeover" ? (listen.tookOver ? "You have the call" : "Taking over") : listen.mode === "talk" ? "Talking into" : "Listening to") : "Ringing you in to"}
            {" "}{listen.target.name}{listen.target.state ? <b className="glf__state glf__state--sm">{dialerStateName(listen.target.state)}</b> : null}
          </span>
          <span className="glf__bar-acts">
            {listen.status === "on" && listen.mode !== "listen" ? (
              <button type="button" className="glf__btn" onClick={() => setListenMuted(!listen.muted)} aria-pressed={listen.muted}>
                {listen.muted ? <MicOff className="size-4" aria-hidden /> : <Mic className="size-4" aria-hidden />}{listen.muted ? "Unmute" : "Mute"}
              </button>
            ) : null}
            {listen.status === "on" && listen.mode === "listen" ? (
              <button type="button" className="glf__btn" onClick={() => void joinCall(listen.target!, "talk")}><Mic className="size-4" aria-hidden />Talk</button>
            ) : null}
            {listen.rep ? (
              <>
                <button type="button" className="glf__btn glf__btn--go" onClick={() => void handOffToRep(listen.target!)}><PhoneForwarded className="size-4" aria-hidden />Hand off to {listen.rep.split(" ")[0]}</button>
                <button type="button" className="glf__btn" onClick={() => void dropRep(listen.target!)}><PhoneOff className="size-4" aria-hidden />Drop {listen.rep.split(" ")[0]}</button>
              </>
            ) : null}
            <button type="button" className="glf__btn glf__btn--end" onClick={leave}><X className="size-4" aria-hidden />{listen.status === "failed" ? "Close" : sureLeave ? "Tap again to hang up on the caller" : "Leave"}</button>
          </span>
          {listen.error ? <p className="glf__err" role="alert">{listen.error}</p> : null}
        </div>
      ) : null}

      {listen.rep && repCall && listen.status === "off" ? (
        <div className="glf__bar glf__bar--on" role="status">
          <span className="glf__bar-who"><i aria-hidden />{listen.rep} is ringing into {repCall.name}'s call{repCall.state ? <b className="glf__state glf__state--sm">{dialerStateName(repCall.state)}</b> : null}</span>
          <span className="glf__bar-acts">
            <button type="button" className="glf__btn glf__btn--go" onClick={async () => { if (await handOffToRep(repCall)) setRepCall(null); }}><PhoneForwarded className="size-4" aria-hidden />Hand off to {listen.rep.split(" ")[0]}</button>
            <button type="button" className="glf__btn" onClick={async () => { if (await dropRep(repCall)) setRepCall(null); }}><PhoneOff className="size-4" aria-hidden />Drop {listen.rep.split(" ")[0]}</button>
          </span>
        </div>
      ) : null}
      <p className="glf__sum">
        <b>{live.length}</b> on a call · {seats.length} signed in
        {floor.isFetching ? <Loader2 className="ml-2 inline size-3.5 animate-spin" aria-hidden /> : null}
      </p>
      {floor.isError ? <p className="glf__err" role="alert">The floor did not load: {(floor.error as Error).message}</p> : null}
      {floor.isLoading ? <p className="glf__note"><Loader2 className="mr-2 inline size-4 animate-spin" aria-hidden />Loading the floor.</p> : null}
      {!floor.isLoading && seats.length === 0 && !floor.isError ? <p className="glf__note">Nobody on your team is signed in to the dialer right now.</p> : null}

      <ul className="glf__list">
        {seats.map((s) => {
          const st = callState(s);
          const calling = onCall(s);
          const mine = listen.target?.dialerUser === s.dialer_user && listen.status !== "off";
          return (
            <li key={s.dialer_user} className={`glf__seat${calling ? " glf__seat--call" : ""}${mine ? " glf__seat--mine" : ""}`}>
              <div className="glf__who">
                <b>{s.name}</b>
                <small>{statusWord(s.status)}{calling && s.call_started_at ? ` · ${callClock(s.call_started_at, now)}` : ""}</small>
                {s.calls_today !== undefined ? <small>{s.calls_today} {s.calls_today === 1 ? "call" : "calls"} · {talkToday(s.talk_today ?? 0)} talk today</small> : null}
                {calling && (s.lead_first || s.lead_city) ? <small>With {[s.lead_first, s.lead_city].filter(Boolean).join(" in ")}</small> : null}
              </div>
              {st ? <b className="glf__state" title="State of the lead on this call">{dialerStateName(st)}</b> : null}
              {calling ? (
                <div className="glf__acts">
                  <button type="button" className="glf__btn" disabled={busy} onClick={() => start(s, "listen")}><Ear className="size-4" aria-hidden />Listen</button>
                  <button type="button" className="glf__btn" disabled={busy} onClick={() => start(s, "talk")}><Headphones className="size-4" aria-hidden />Talk</button>
                  <button type="button" className="glf__btn glf__btn--take" disabled={busy} onClick={() => start(s, "takeover")}><ShieldAlert className="size-4" aria-hidden />Take over</button>
                  <button type="button" className="glf__btn glf__btn--go" disabled={busy} onClick={() => { setQ(""); setRepFor(target(s)); }}><UserPlus className="size-4" aria-hidden />Send to rep</button>
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>

      {repFor ? (
        <div className="glf__reps" role="dialog" aria-label={`Send ${repFor.name}'s call to a rep`}>
          <div className="glf__reps-head">
            <b>Send {repFor.name.split(" ")[0]}'s {repFor.state ?? ""} call to a rep</b>
            <button type="button" className="glf__x" onClick={() => setRepFor(null)} aria-label="Close"><X className="size-4" aria-hidden /></button>
          </div>
          <p className="glf__note">Their phone rings into the call. The agent stays on until you press Hand off.</p>
          <label className="glf__find"><Search className="size-4" aria-hidden /><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Find a rep" autoFocus /></label>
          {helpers.isLoading ? <p className="glf__note"><Loader2 className="mr-2 inline size-4 animate-spin" aria-hidden />Loading reps.</p> : null}
          <ul className="glf__list">
            {reps.map((h) => (
              <li key={h.agent_id}>
                <button type="button" className="glf__rep" onClick={async () => {
                  const t = repFor; setRepFor(null);
                  if (await ringRep(t, { agentId: h.agent_id, name: h.name })) setRepCall(t);
                }}>
                  <i className={h.on_dialer ? "glf__dot glf__dot--on" : "glf__dot"} aria-hidden />
                  <b>{h.name}</b><small>{h.deals_30d} deals in 30 days</small>
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
