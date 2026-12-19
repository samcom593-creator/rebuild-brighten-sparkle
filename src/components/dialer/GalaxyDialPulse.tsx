import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { loadPulse, pulseKey } from "@/lib/galaxyDialerQueries";
import { campaignLabel } from "@/lib/galaxyDialer";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { PULSE_LABEL, QUIET_MOVE_MS, pulseSummary, quietFor, readySinceOf, voicemailSummary } from "@/lib/galaxyDialPulse";
import "@/styles/galaxy-dialer-more.css";

/** How long a move note stays on the strip. */
const MOVE_NOTE_MS = 3 * 60_000;

/**
 * The strip over the call screen while an agent dials: what the dialer just did for them (voicemail skipped, no answer,
 * live person), newest first, so a quiet minute reads as "it is working" and not "it is broken". Fixed height, so the
 * line under it never jumps when results arrive. Says so when the dialer moved them to another state (Sam 12-11).
 * Sam 2026-12-18: agents never see a dial counter or lead inventory. The shared queue's attempt count and an empty
 * line are words for them; the numbers stay on the owner's view (showCounts).
 */
export function GalaxyDialPulse({ campaign, showCounts = false, noCallable = false }: {
  campaign: string; showCounts?: boolean; noCallable?: boolean;
}) {
  const run = useDialerEngine((s) => s.run);
  const pulse = useQuery({ queryKey: [...pulseKey(campaign), run?.userId], queryFn: () => loadPulse(campaign), refetchInterval: 20_000, staleTime: 15_000, retry: 1 });
  const status = useDialerEngine((s) => s.callStatus);
  const statusAt = useDialerEngine((s) => s.callStatusAt);
  const moveNote = useDialerEngine((s) => s.moveNote);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 2_000); return () => window.clearInterval(id); }, []);
  const d = pulse.data;
  const quiet = quietFor(d, now);
  const recent = (d?.ok ? d.recent ?? [] : []).slice(0, 10);
  const lastVoicemail = recent.find((event) => event.k === "vm");
  const stuck = !!run && status === "ready" && now - readySinceOf(run.at, statusAt, d?.recent) >= QUIET_MOVE_MS;
  const activeMoveNote = moveNote && now - moveNote.at < MOVE_NOTE_MS;
  const attempts = d?.ok && d.campaign === campaign ? d.dialed ?? 0 : null;
  const summary = showCounts && attempts
    ? pulseSummary(d)
    : showCounts && attempts !== null ? `${attempts} ${attempts === 1 ? "attempt" : "attempts"} on this queue · ${voicemailSummary(d)}`
    : attempts !== null ? (attempts > 0 ? "Dialing for you · voicemails skipped automatically" : "Warming up this line")
    : pulse.isError ? "Recent dialer activity unavailable" : "Checking this queue's activity";
  const note = noCallable
    ? showCounts ? "No leads are callable in this queue right now." : "This line is quiet right now. Calls start as soon as leads are ready."
    : activeMoveNote
    ? moveNote.text
    : stuck
      ? `You’ve been ready for 30 seconds on ${campaignLabel(campaign)}. You’re still in line for the next call.`
      : quiet !== null && quiet > 180
        ? "Nothing dialed in the last 3 minutes. If you are on Ready, tap Fix my dialer."
        : "The dialer screens for voicemail and routes the next available call to you.";
  return (
    <div className="gpl" role="status" aria-live="polite">
      <p className="gpl__sum"><i className="gpl__dot" aria-hidden />{summary}</p>
      {showCounts ? <ol className="gpl__row" aria-label="Last calls the dialer made for you, newest first">
        {recent.map((e) => (
          <li key={`${e.at}-${e.k}`} className={`gpl__chip gpl__chip--${e.k}`}>{PULSE_LABEL[e.k] ?? e.k}</li>
        ))}
        {recent.length === 0 && attempts === 0 ? <li className="gpl__chip gpl__chip--na">No recent attempts</li> : null}
      </ol> : lastVoicemail ? (
        <div className="gpl__row">
          <span key={lastVoicemail.at} className="gpl__chip gpl__chip--vm">
            {status === "ready" ? "Voicemail skipped · dialing continues" : "Voicemail skipped automatically"}
          </span>
        </div>
      ) : null}
      <p className={!noCallable && activeMoveNote ? "gpl__note gpl__note--moved" : "gpl__note"} title={note}>{note}</p>
    </div>
  );
}
