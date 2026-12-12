import { useEffect, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import { campaignLabel, sendDialerCommand } from "@/lib/galaxyDialer";
import { loadPulse, pulseKey } from "@/lib/galaxyDialerQueries";
import { useDialerEngine, type DialerRun } from "@/lib/galaxyDialerEngine";
import { lineType, moveTarget, readySinceOf, type DialPulse } from "@/lib/galaxyDialPulse";

/** How often the mover looks. A move happens at most 15 s after the 10-minute mark. */
const TICK_MS = 15_000;
/** A moved-to line that has not signed in by then is treated as refused, and the agent goes back to the line that worked. */
const SIGN_IN_MS = 60_000;
/** Call statuses that prove the dialer let the agent in. */
const SIGNED_IN = new Set(["ready", "incall", "paused", "dispo", "saved", "dead"]);

/**
 * Sam 12-11 ("people complain they haven't talked in 10 minutes ... put measures in place so this never happens
 * again"): an agent on Ready for 10 straight minutes with no live person is moved, by itself, to another of their
 * states for the same lead type, the one with the most real conversations per dial today. Never on a call, never while
 * paused or wrapping up: only a fresh Ready counts. Lives in the dialer host, so it works on every page.
 */
export function useQuietLineMover(run: DialerRun | null, line: { login: string; pass: string } | null, enabled: boolean) {
  const campaign = run?.campaign ?? "";
  const on = enabled && !!run && !!line && lineType(campaign) !== null;
  const pulse = useQuery({ queryKey: [...pulseKey(campaign), run?.userId], queryFn: () => loadPulse(campaign), enabled: on, refetchInterval: 20_000, staleTime: 15_000, retry: 1 });
  const latest = useRef<DialPulse | undefined>(undefined);
  latest.current = pulse.isError ? undefined : pulse.data;
  // Lines already left this sitting, so a run of quiet states is walked through before any is tried again.
  const tried = useRef<string[]>([]);
  // Lines the dialer would not sign this agent in on (a seat state outside their licence group: Myles 12-11). Never again.
  const refused = useRef<string[]>([]);
  const pending = useRef<{ from: string; to: string } | null>(null);

  // After a move: the new line must sign in within a minute, or the agent goes straight back to the line that worked.
  useEffect(() => {
    const move = pending.current;
    if (!on || !run || !move || move.to !== run.campaign) return;
    const t = window.setTimeout(() => {
      pending.current = null;
      const s = useDialerEngine.getState();
      if (s.run?.round !== run.round || SIGNED_IN.has(s.callStatus ?? "")) return;
      refused.current = [...refused.current, move.to];
      s.setMoveNote(`${campaignLabel(move.to)} would not open for you, so you are back on ${campaignLabel(move.from)}.`);
      s.restart();
      window.setTimeout(() => useDialerEngine.getState().start(run.userId, move.from), 1500);
    }, SIGN_IN_MS);
    return () => window.clearTimeout(t);
  }, [on, run]);
  useEffect(() => {
    if (!on || !run || !line) return;
    let moving = false;
    const id = window.setInterval(() => {
      const st = useDialerEngine.getState();
      if (moving || st.run?.round !== run.round || st.callStatus !== "ready") return;
      const d = latest.current;
      if (!d?.ok || !d.lines?.length || !d.taken_at || Date.now() - Date.parse(d.taken_at) >= 5 * 60_000) return;
      const now = Date.now();
      const readySince = readySinceOf(run.at, st.callStatusAt, d.recent);
      let next = moveTarget({ campaign, readySince, now, lines: d.lines, tried: [...tried.current, ...refused.current] });
      if (!next && tried.current.length) {
        tried.current = [];
        next = moveTarget({ campaign, readySince, now, lines: d.lines, tried: refused.current });
      }
      if (!next) return;
      moving = true;
      const to = next;
      tried.current = [...tried.current, campaign];
      pending.current = { from: campaign, to };
      const reason = d.lines.find(l => l.id === campaign)?.ready === 0 ? "No callable leads left" : "No live person in 10 minutes";
      st.setMoveNote(`${reason} on ${campaignLabel(campaign)}. Moving to ${campaignLabel(to)}.`);
      // The same steps as End session then Start: sign out of the quiet line, then sign in on the new one.
      void sendDialerCommand(line, { fn: "logout" }).finally(() => {
        window.setTimeout(() => {
          const s = useDialerEngine.getState();
          if (s.run?.round !== run.round) return;
          s.restart();
          window.setTimeout(() => useDialerEngine.getState().start(run.userId, to), 1500);
        }, 2000);
      });
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [on, run, line, campaign]);
}
