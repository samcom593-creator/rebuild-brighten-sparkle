import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { loadPulse, pulseKey } from "@/lib/galaxyDialerQueries";
import { campaignLabel } from "@/lib/galaxyDialer";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { PULSE_LABEL, QUIET_MOVE_MS, pulseSummary, quietFor, readySinceOf } from "@/lib/galaxyDialPulse";
import "@/styles/galaxy-dialer-more.css";

/** How long a move note stays on the strip. */
const MOVE_NOTE_MS = 3 * 60_000;

/**
 * The strip over the call screen while an agent dials: what the dialer just did for them (voicemail skipped, no answer,
 * live person), newest first, so a quiet minute reads as "it is working" and not "it is broken". Fixed height, so the
 * line under it never jumps when results arrive. Says so when the dialer moved them to another state (Sam 12-11).
 */
export function GalaxyDialPulse({ campaign }: { campaign: string }) {
  const run = useDialerEngine((s) => s.run);
  const pulse = useQuery({ queryKey: [...pulseKey(campaign), run?.userId], queryFn: () => loadPulse(campaign), refetchInterval: 20_000, staleTime: 15_000, retry: 1 });
  const status = useDialerEngine((s) => s.callStatus);
  const statusAt = useDialerEngine((s) => s.callStatusAt);
  const moveNote = useDialerEngine((s) => s.moveNote);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { const id = window.setInterval(() => setNow(Date.now()), 15_000); return () => window.clearInterval(id); }, []);
  const d = pulse.data;
  const quiet = quietFor(d, now);
  const recent = (d?.ok ? d.recent ?? [] : []).slice(0, 10);
  const stuck = !!run && status === "ready" && now - readySinceOf(run.at, statusAt, d?.recent) >= QUIET_MOVE_MS + 60_000;
  const note = moveNote && now - moveNote.at < MOVE_NOTE_MS
    ? moveNote.text
    : stuck
      ? `No live person in 10 minutes on ${campaignLabel(campaign)} and no other state of yours has this lead type ready. Tap End session and pick another lead type.`
      : quiet !== null && quiet > 180
        ? "Nothing dialed in the last 3 minutes. If you are on Ready, tap Fix my dialer."
        : "Voicemails are hung up for you, so you only hear real people. Stay on Ready: the next call comes in by itself.";
  return (
    <div className="gpl" role="status" aria-live="polite">
      <p className="gpl__sum"><i className="gpl__dot" aria-hidden />{pulseSummary(d)}</p>
      <ol className="gpl__row" aria-label="Last calls the dialer made for you, newest first">
        {recent.map((e) => (
          <li key={`${e.at}-${e.k}`} className={`gpl__chip gpl__chip--${e.k}`}>{PULSE_LABEL[e.k] ?? e.k}</li>
        ))}
        {recent.length === 0 ? <li className="gpl__chip gpl__chip--na">Dialing…</li> : null}
      </ol>
      <p className={moveNote && now - moveNote.at < MOVE_NOTE_MS ? "gpl__note gpl__note--moved" : "gpl__note"} title={note}>{note}</p>
    </div>
  );
}
