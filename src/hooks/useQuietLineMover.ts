import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { campaignLabel, sendDialerCommand } from "@/lib/galaxyDialer";
import { loadPulse, pulseKey } from "@/lib/galaxyDialerQueries";
import { useDialerEngine, type DialerRun } from "@/lib/galaxyDialerEngine";
import { isStatePool, lineType, moveTarget, readySinceOf, type DialPulse } from "@/lib/galaxyDialPulse";

/** How often the mover looks. Only reads local state between pulse updates. */
const TICK_MS = 2_000;
/** A moved-to line that has not signed in by then is treated as refused, and the agent goes back to the line that worked. */
const SIGN_IN_MS = 60_000;
/** Call statuses that prove the dialer let the agent in. */
const SIGNED_IN = new Set(["ready", "incall", "paused", "dispo", "saved", "dead"]);

/** Check each Ready stretch while the agent is signed in, including when the dialer is docked. */
export function useQuietLineMover(run: DialerRun | null, line: { login: string; pass: string } | null, enabled: boolean, afterEmpty?: readonly string[]) {
  const campaign = run?.campaign ?? "";
  const on = enabled && !!run && !!line && lineType(campaign) !== null;
  const pulse = useQuery({ queryKey: [...pulseKey(campaign), run?.userId], queryFn: () => loadPulse(campaign), enabled: on, refetchInterval: 20_000, staleTime: 15_000, retry: 1 });
  const status = useDialerEngine(s => s.callStatus);
  const latest = useRef<DialPulse | undefined>(undefined);
  latest.current = pulse.isError ? undefined : pulse.data;
  // Lines already left this sitting, so a run of quiet states is walked through before any is tried again.
  const tried = useRef<string[]>([]);
  // Lines the dialer would not sign this agent in on (a seat state outside their licence group: Myles 12-11). Never again.
  const refused = useRef<string[]>([]);
  const pending = useRef<{ from: string; to: string; round: number; manualControlVersion: number } | null>(null);

  const leaving = useRef<{ round: number; from: string; to: string; manualControlVersion: number } | null>(null);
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
    if ((lineType(move.to) !== "VET" && !stateMove) || status !== "paused" || !initialLoginPause ||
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
    if (st.manualControlVersion !== move.manualControlVersion) return;
    st.start(run.userId, move.to);
    const next = useDialerEngine.getState().run;
    if (next) pending.current = { ...move, round: next.round };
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
  useEffect(() => {
    if (!on || !run || !line) return;
    const id = window.setInterval(() => {
      const st = useDialerEngine.getState();
      if (leaving.current || st.run?.round !== run.round || st.callStatus !== "ready" || st.manualPause) return;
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
  }, [on, run, line, campaign, afterEmpty]);
}
