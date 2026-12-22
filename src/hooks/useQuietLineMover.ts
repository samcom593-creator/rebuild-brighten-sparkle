import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { LEAD_TYPES, campaignLabel, sendDialerCommand } from "@/lib/galaxyDialer";
import { loadPulse, pulseKey } from "@/lib/galaxyDialerQueries";
import { assignedQueueFor, useAssignedDialQueue } from "@/lib/assignedDialQueue";
import { useDialerEngine, type DialerRun } from "@/lib/galaxyDialerEngine";
import { isStatePool, lineType, moveTarget, readySinceOf, typeTarget, type DialPulse } from "@/lib/galaxyDialPulse";

/** How often the mover looks. Only reads local state between pulse updates. */
const TICK_MS = 2_000;
/** A moved-to line that has not signed in by then is treated as refused, and the agent goes back to the line that worked. */
const SIGN_IN_MS = 60_000;
/** A picked switch the dialer has not acted on by then is dropped, so the agent can pick again. */
const SWITCH_MS = 30_000;
/** Call statuses that prove the dialer let the agent in. */
const SIGNED_IN = new Set(["ready", "incall", "paused", "dispo", "saved", "dead"]);

/** asked: the agent picked this lead type themselves. resume: they were Ready, so calling carries on after the sign-in. */
type Move = { from: string; to: string; round: number; manualControlVersion: number; asked?: boolean; resume?: boolean };

/**
 * Check each Ready stretch while the agent is signed in, including when the dialer is docked. `enabled` covers only the
 * automatic moves; a lead type the agent picks while on the phones is always honored (Sam 12-16: "It must be able to
 * switch from FEX to veterans for everyone"), and never in the middle of a call.
 */
export function useQuietLineMover(run: DialerRun | null, line: { login: string; pass: string } | null, enabled: boolean, afterEmpty?: readonly string[]) {
  const campaign = run?.campaign ?? "";
  const assigned = useAssignedDialQueue(s => assignedQueueFor(s.queue, run?.userId));
  const on = !!run && !!line && lineType(campaign) !== null && !assigned?.items.length;
  const ask = useDialerEngine(s => s.typeAsk);
  const pulse = useQuery({ queryKey: [...pulseKey(campaign), run?.userId], queryFn: () => loadPulse(campaign), enabled: on && (enabled || !!ask), refetchInterval: 20_000, staleTime: 15_000, retry: 1 });
  const status = useDialerEngine(s => s.callStatus);
  const latest = useRef<DialPulse | undefined>(undefined);
  latest.current = pulse.isError ? undefined : pulse.data;
  // Lines already left this sitting, so a run of quiet states is walked through before any is tried again.
  const tried = useRef<string[]>([]);
  // Lines the dialer would not sign this agent in on (a seat state outside their licence group: Myles 12-11). Never again.
  const refused = useRef<string[]>([]);
  const pending = useRef<Move | null>(null);

  const leaving = useRef<Move | null>(null);
  const initialLoginPause = useDialerEngine(s => s.initialLoginPause);
  useEffect(() => {
    if (status === "incall" || !run) tried.current = [];
    if (leaving.current?.round !== run?.round) leaving.current = null;
    if (!run) { refused.current = []; pending.current = null; }
  }, [run, status]);

  useEffect(() => {
    const move = pending.current;
    if (!on || !line || !move || run?.round !== move.round || run.campaign !== move.to || !SIGNED_IN.has(status ?? "")) return;
    pending.current = null;
    const st = useDialerEngine.getState();
    const stateMove = isStatePool(move.from) && isStatePool(move.to);
    if (move.asked && status === "paused" && !move.resume) {
      st.setMoveNote(`You are on ${campaignLabel(move.to)}. Press Start calling when you are ready.`);
      return;
    }
    if ((!move.asked && lineType(move.to) !== "VET" && !stateMove) || status !== "paused" || !initialLoginPause ||
        st.manualControlVersion !== move.manualControlVersion) return;
    // This automatic handoff began while the agent was Ready. Only continue
    // through the destination's default login pause, once per sign-in.
    void sendDialerCommand(line, { fn: "resume" }).then(sent => {
      const latest = useDialerEngine.getState();
      if (!sent && latest.run?.round === move.round && latest.manualControlVersion === move.manualControlVersion) {
        latest.setMoveNote(`Signed in to ${campaignLabel(move.to)}. Press Start calling to resume.`);
      }
    });
  }, [on, line, run, status, initialLoginPause]);

  // The native logout can be deferred by an incoming call. Keep the phone mounted until the dialer confirms logout.
  useEffect(() => {
    const move = leaving.current;
    if (!on || !run || move?.round !== run.round || status !== "offline") return;
    leaving.current = null;
    const st = useDialerEngine.getState();
    // A type picked while this sign-out was already under way wins over the line the mover had chosen.
    const picked = st.typeAsk ? typeTarget(run.campaign, st.typeAsk, latest.current?.lines ?? [], refused.current) : null;
    const asked = move.asked || !!picked;
    // Pausing cancels an automatic move. A picked switch still happens, and the agent stays paused after it.
    if (!asked && st.manualControlVersion !== move.manualControlVersion) return;
    // Tapped back to the type they were on while it signed out: open the line they came from.
    const to = picked ?? (move.asked && !st.typeAsk ? run.campaign : move.to);
    st.askType(null);
    st.start(run.userId, to);
    const next = useDialerEngine.getState().run;
    if (next) pending.current = { ...move, to, asked, resume: move.resume ?? true, round: next.round };
  }, [on, run, status]);

  // After a move: the new line must sign in within a minute, or the agent goes straight back to the line that worked.
  useEffect(() => {
    const move = pending.current;
    if (!on || !run || !move || move.round !== run.round || move.to !== run.campaign) return;
    const t = window.setTimeout(() => {
      if (pending.current !== move) return;
      pending.current = null;
      const s = useDialerEngine.getState();
      if (s.run?.round !== run.round || s.manualControlVersion !== move.manualControlVersion || SIGNED_IN.has(s.callStatus ?? "")) return;
      if (s.callStatus !== "offline" && s.callStatus !== "problem") {
        s.setMoveNote(`Waiting for ${campaignLabel(move.to)} to confirm your sign-in.`);
        return;
      }
      refused.current = [...refused.current, move.to];
      s.setMoveNote(`${campaignLabel(move.to)} would not open for you, so you are back on ${campaignLabel(move.from)}.`);
      s.start(run.userId, move.from);
    }, SIGN_IN_MS);
    return () => window.clearTimeout(t);
  }, [on, run]);
  // The agent picked a lead type while on the phones. On a call it waits for the result to be saved.
  const fresh = pulse.data;
  const noPulse = pulse.isError;
  useEffect(() => {
    if (!on || !run || !line || !ask || leaving.current || pending.current) return;
    const st = useDialerEngine.getState();
    if (ask === lineType(campaign)) { st.askType(null); return; }
    if ((status !== "ready" && status !== "paused") || (!fresh && !noPulse)) return;
    const stay = `Staying on ${campaignLabel(campaign)}.`;
    if (noPulse || !fresh?.ok) {
      st.askType(null);
      st.setMoveNote(`Couldn't check your lines just now. ${stay} Tap it again in a minute.`);
      return;
    }
    const to = typeTarget(campaign, ask, fresh.lines ?? [], refused.current);
    if (!to) {
      st.askType(null);
      st.setMoveNote(`No ${LEAD_TYPES[ask] ?? ask} leads can be called right now. ${stay}`);
      return;
    }
    const move: Move = { round: run.round, from: campaign, to, manualControlVersion: st.manualControlVersion, asked: true, resume: status === "ready" && !st.manualPause };
    leaving.current = move;
    st.setMoveNote(`Switching to ${campaignLabel(to)}.`);
    const drop = () => {
      if (leaving.current !== move) return;
      leaving.current = null;
      useDialerEngine.getState().askType(null);
      useDialerEngine.getState().setMoveNote(`Couldn't switch. ${stay} Tap it again.`);
    };
    void sendDialerCommand(line, { fn: "logout" }).then(sent => {
      if (!sent) { drop(); return; }
      const check = () => window.setTimeout(() => {
        if (leaving.current !== move) return;
        const now = useDialerEngine.getState().callStatus;
        if (now === "ready" || now === "paused") drop(); else check();
      }, SWITCH_MS);
      check();
    });
  }, [on, run, line, campaign, ask, status, fresh, noPulse]);
  useEffect(() => {
    if (!on || !enabled || !run || !line) return;
    const id = window.setInterval(() => {
      const st = useDialerEngine.getState();
      if (leaving.current || st.run?.round !== run.round || st.callStatus !== "ready" || st.manualPause || st.typeAsk) return;
      const d = latest.current;
      const now = Date.now();
      const sampleAt = Date.parse(d?.taken_at ?? "");
      if (!d?.ok || d.campaign !== campaign || !d.lines?.length ||
          !Number.isFinite(sampleAt) || sampleAt > now || now - sampleAt > 90_000) return;
      const readySince = readySinceOf(run.at, st.callStatusAt, d.recent);
      const next = moveTarget({ campaign, readySince, now, lines: d.lines, afterEmpty, tried: [...tried.current, ...refused.current] });
      if (!next) return;
      const request = { round: run.round, from: campaign, to: next, manualControlVersion: st.manualControlVersion };
      leaving.current = request;
      tried.current = [...tried.current, campaign];
      st.setMoveNote(`Checking into ${campaignLabel(next)} after ${Math.floor((now - readySince) / 1000)} seconds on Ready.`);
      void sendDialerCommand(line, { fn: "logout" }).then(sent => {
        if (!sent && leaving.current === request) {
          leaving.current = null;
          refused.current = [...refused.current, next];
          st.setMoveNote(`Couldn't switch lines. Staying on ${campaignLabel(campaign)}.`);
        }
      });
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [on, enabled, run, line, campaign, afterEmpty]);
}
