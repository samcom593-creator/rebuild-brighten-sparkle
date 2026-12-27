import type { DialPulse } from "@/lib/galaxyDialPulse";

/**
 * The small decisions the dialer line makes on every render, kept apart from the components so each one can be tested
 * without a live call. Nothing here reads the network or the clock.
 */

/** A customer is on the line, or the call just ended and its outcome is still owed. */
export function isLiveCallStatus(status: string | null | undefined): boolean {
  return status === "incall" || status === "dead" || status === "dispo";
}

/**
 * Whether this tab must still treat the line as on a call. The status goes unreadable mid-call when the site sign-in
 * drops or reads fail (it reads null then). That keeps the call live until a status that is not a call arrives.
 */
export function callStillLive(wasLive: boolean, status: string | null): boolean {
  return isLiveCallStatus(status) || (wasLive && status === null);
}

export type HostView = "none" | "connecting" | "line";

/**
 * What the line host draws. The frame and call screen stay up for the agent who started the line. With no site sign-in
 * (a sign-out in another tab, a failed token refresh) they stay only while a call is live, so a customer is never cut
 * off because the site session blinked. Anyone else signed in ends the line at once. Between Start and the seat check
 * the stage says the line is connecting instead of sitting empty.
 */
export function hostView(a: {
  runRound: number | null; runUserId: string | null; lineRound: number | null; userId: string | null; callLive: boolean;
}): HostView {
  if (a.runRound === null) return "none";
  if (a.userId !== null && a.userId !== a.runUserId) return "none";
  if (a.lineRound === a.runRound) return a.userId !== null || a.callLive ? "line" : "none";
  return a.userId !== null ? "connecting" : "none";
}

/** Whether a seat check sends the agent back to Start now. A seat switched off mid-call waits until the call ends. */
export function seatCheckEndsLine(a: { revokedBeforeStart: boolean; startCheckFailed: boolean; seatOff: boolean; callLive: boolean }): boolean {
  return a.revokedBeforeStart || a.startCheckFailed || (a.seatOff && !a.callLive);
}

/** What the start screen says after a seat check sent the agent back. A seat that is off has its own screen. */
export function bounceNote(a: { revokedBeforeStart: boolean; startCheckFailed: boolean }): string | null {
  if (a.revokedBeforeStart) return "Your line assignment changed. Select a current lead type and press Start dialing again.";
  if (a.startCheckFailed) return "Could not verify your line. Press Start dialing to try again.";
  return null;
}

/** The Galaxy phone stays signed in, and may be rung, only while the dialer session is open. */
export function phoneMayRing(status: string | null): boolean {
  return status !== "offline" && status !== "problem";
}

export type OutcomeStep = "send" | "hang-up-then-wait" | "wait";

/**
 * What a tapped outcome does. The dialer takes it only once its outcome step has been open a moment. While the row
 * still says the customer hung up ("dead"), the one automatic hang-up did not take, so it is sent again; otherwise the
 * outcome step never opens and the tap can never save.
 */
export function outcomeStep(a: { status: string | null; fresh: boolean; sinceStatusMs: number; settleMs: number }): OutcomeStep {
  if (a.status === "dispo" && a.sinceStatusMs > a.settleMs) return "send";
  if (a.status === "dead" && a.fresh) return "hang-up-then-wait";
  return "wait";
}

/**
 * The baseline the call screen compares rows against. A sign-in row that arrived on the live channel was written after
 * this screen subscribed, so it belongs to this line even when the first read landed after it. The snapshot read has no
 * event name and can only be dated with the browser clock, so it keeps the usual baseline.
 */
export function screenBaseline(baseline: string | null | undefined, loginSeenLive: boolean): string | null | undefined {
  return loginSeenLive ? null : baseline;
}

/** The waiting strip's one-line note: a long quiet stretch outranks the "still dialing" reassurance. */
export function pulseNote(a: { noCallable: boolean; moveNote: string | null; stuck: boolean; quietSec: number | null }): string {
  if (a.noCallable) return "No leads are callable in this queue right now.";
  if (a.moveNote) return a.moveNote;
  if (a.quietSec !== null && a.quietSec > 180) return "Nothing dialed in the last 3 minutes. If you are on Ready, tap Fix my dialer.";
  if (a.stuck) return "Still dialing. Stay ready for the next call.";
  return "The dialer screens for voicemail and routes the next available call to you.";
}

/** The waiting strip's summary when there are no counts to show. An answer that says no is never "checking". */
export function pulseWaitingText(d: DialPulse | null | undefined, isError: boolean): string {
  if (d?.ok === false) return d.reason === "stale" ? "Dialer activity is running more than 5 minutes behind." : "Recent dialer activity unavailable";
  return isError ? "Recent dialer activity unavailable" : "Checking this queue's activity";
}

/** The Reload button in Fix my dialer. A reload ends the line, so it is off during a call and says so otherwise. */
export function reloadAdvice(a: { lineRunning: boolean; callStatus: string | null }): { disabled: boolean; text: string } {
  if (a.lineRunning && isLiveCallStatus(a.callStatus)) return { disabled: true, text: "Not during a call. Hang up and save the outcome first." };
  return {
    disabled: false,
    text: a.lineRunning ? "When the page itself looks wrong. It closes your line, so press Start dialing again after." : "When the page itself looks wrong.",
  };
}
