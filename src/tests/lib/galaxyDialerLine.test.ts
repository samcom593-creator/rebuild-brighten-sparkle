import { describe, expect, it } from "vitest";
import {
  bounceNote, callStillLive, hostView, isLiveCallStatus, outcomeStep, phoneMayRing, pulseNote, pulseWaitingText,
  reloadAdvice, screenBaseline, seatCheckEndsLine,
} from "@/lib/galaxyDialerLine";

const line = { runRound: 3, runUserId: "agent-1", lineRound: 3 };

describe("a live call survives the site sign-in blinking (finding 3)", () => {
  it("counts incall, dead and dispo as a live call", () => {
    expect(["incall", "dead", "dispo"].every(isLiveCallStatus)).toBe(true);
    expect(["ready", "paused", "saved", "offline", "problem", null].some(isLiveCallStatus)).toBe(false);
  });

  it("holds a live call while the status reads null (signed out, reads failing) and lets go on a known status", () => {
    let live = callStillLive(false, "incall");
    expect(live).toBe(true);
    live = callStillLive(live, null);
    expect(live).toBe(true);
    live = callStillLive(live, null);
    expect(live).toBe(true);
    expect(callStillLive(live, "saved")).toBe(false);
    expect(callStillLive(false, null)).toBe(false);
  });

  it("keeps the frame and call screen with no site user while a call is live", () => {
    expect(hostView({ ...line, userId: null, callLive: true })).toBe("line");
  });

  it("closes them with no site user once no call is live, as before", () => {
    expect(hostView({ ...line, userId: null, callLive: false })).toBe("none");
  });

  it("ends the line at once for a different signed-in user, even mid-call", () => {
    expect(hostView({ ...line, userId: "agent-2", callLive: true })).toBe("none");
  });

  it("shows the line to the agent who started it", () => {
    expect(hostView({ ...line, userId: "agent-1", callLive: false })).toBe("line");
    expect(hostView({ runRound: null, runUserId: null, lineRound: null, userId: "agent-1", callLive: false })).toBe("none");
  });
});

describe("the seat re-check never cuts a live call (finding 4)", () => {
  const base = { revokedBeforeStart: false, startCheckFailed: false };

  it("waits while a call is live", () => {
    expect(seatCheckEndsLine({ ...base, seatOff: true, callLive: true })).toBe(false);
  });

  it("closes the line as soon as the call is over", () => {
    expect(seatCheckEndsLine({ ...base, seatOff: true, callLive: false })).toBe(true);
  });

  it("still refuses a revoked campaign or a failed start check, and leaves a healthy seat alone", () => {
    expect(seatCheckEndsLine({ revokedBeforeStart: true, startCheckFailed: false, seatOff: false, callLive: false })).toBe(true);
    expect(seatCheckEndsLine({ revokedBeforeStart: false, startCheckFailed: true, seatOff: false, callLive: false })).toBe(true);
    expect(seatCheckEndsLine({ ...base, seatOff: false, callLive: false })).toBe(false);
  });
});

describe("a tapped outcome on a call still marked dead (finding 5)", () => {
  const settleMs = 1600;

  it("sends the hang-up again, then waits for the outcome step", () => {
    expect(outcomeStep({ status: "dead", fresh: true, sinceStatusMs: 30_000, settleMs })).toBe("hang-up-then-wait");
  });

  it("sends the outcome once the outcome step has settled", () => {
    expect(outcomeStep({ status: "dispo", fresh: true, sinceStatusMs: 2_000, settleMs })).toBe("send");
    expect(outcomeStep({ status: "dispo", fresh: true, sinceStatusMs: 500, settleMs })).toBe("wait");
  });

  it("does not act on a row it cannot trust or on a live call", () => {
    expect(outcomeStep({ status: "dead", fresh: false, sinceStatusMs: 30_000, settleMs })).toBe("wait");
    expect(outcomeStep({ status: "incall", fresh: true, sinceStatusMs: 30_000, settleMs })).toBe("wait");
  });
});

describe("the first read landing after the sign-in (finding 6)", () => {
  it("moves on from Connecting when the sign-in came on the live channel", () => {
    expect(screenBaseline("2026-12-25T10:00:00Z", true)).toBeNull();
  });

  it("keeps the usual baseline for a snapshot read, which only the browser clock could date", () => {
    expect(screenBaseline("2026-12-25T10:00:00Z", false)).toBe("2026-12-25T10:00:00Z");
    expect(screenBaseline(undefined, false)).toBeUndefined();
  });
});

describe("a closed session keeps no phone (finding 7)", () => {
  it("keeps no phone and asks for no ring when the session is offline or in trouble", () => {
    expect(phoneMayRing("offline")).toBe(false);
    expect(phoneMayRing("problem")).toBe(false);
  });

  it("keeps the phone through the rest of the line, including before the first status", () => {
    for (const s of [null, "paused", "ready", "incall", "dead", "dispo", "saved"]) expect(phoneMayRing(s)).toBe(true);
  });
});

describe("the waiting strip (finding 2)", () => {
  const quiet = { noCallable: false, moveNote: null };

  it("tells a Ready agent nothing was dialed in 3 minutes, even after the still-dialing point", () => {
    expect(pulseNote({ ...quiet, stuck: true, quietSec: 200 })).toBe("Nothing dialed in the last 3 minutes. If you are on Ready, tap Fix my dialer.");
  });

  it("says it is still dialing before the 3 minutes are up", () => {
    expect(pulseNote({ ...quiet, stuck: true, quietSec: 90 })).toBe("Still dialing. Stay ready for the next call.");
    expect(pulseNote({ ...quiet, stuck: false, quietSec: null })).toBe("The dialer screens for voicemail and routes the next available call to you.");
  });

  it("keeps an empty queue and a move note ahead of the quiet warning", () => {
    expect(pulseNote({ noCallable: true, moveNote: "Moved", stuck: true, quietSec: 900 })).toBe("No leads are callable in this queue right now.");
    expect(pulseNote({ noCallable: false, moveNote: "Moved you to Texas.", stuck: true, quietSec: 900 })).toBe("Moved you to Texas.");
  });

  it("never says Checking forever when the answer is no", () => {
    expect(pulseWaitingText({ ok: false, reason: "stale" }, false)).toBe("Dialer activity is running more than 5 minutes behind.");
    expect(pulseWaitingText({ ok: false }, false)).toBe("Recent dialer activity unavailable");
    expect(pulseWaitingText(undefined, true)).toBe("Recent dialer activity unavailable");
    expect(pulseWaitingText(undefined, false)).toBe("Checking this queue's activity");
  });
});

describe("Start and Reload say what really happens (finding 12)", () => {
  it("shows Connecting on the stage between Start and the seat check", () => {
    expect(hostView({ runRound: 4, runUserId: "agent-1", lineRound: 3, userId: "agent-1", callLive: false })).toBe("connecting");
    expect(hostView({ runRound: 4, runUserId: "agent-1", lineRound: null, userId: "agent-1", callLive: false })).toBe("connecting");
    expect(hostView({ runRound: 4, runUserId: "agent-1", lineRound: null, userId: null, callLive: false })).toBe("none");
  });

  it("says why Start bounced", () => {
    expect(bounceNote({ revokedBeforeStart: true, startCheckFailed: false })).toBe("Your line assignment changed. Select a current lead type and press Start dialing again.");
    expect(bounceNote({ revokedBeforeStart: false, startCheckFailed: true })).toBe("Could not verify your line. Press Start dialing to try again.");
    expect(bounceNote({ revokedBeforeStart: false, startCheckFailed: false })).toBeNull();
  });

  it("turns Reload off during a call and never promises the line signs back in", () => {
    expect(reloadAdvice({ lineRunning: true, callStatus: "incall" })).toEqual({ disabled: true, text: "Not during a call. Hang up and save the outcome first." });
    expect(reloadAdvice({ lineRunning: true, callStatus: "dispo" }).disabled).toBe(true);
    const between = reloadAdvice({ lineRunning: true, callStatus: "ready" });
    expect(between.disabled).toBe(false);
    expect(between.text).toMatch(/closes your line/);
    expect(reloadAdvice({ lineRunning: false, callStatus: null })).toEqual({ disabled: false, text: "When the page itself looks wrong." });
    for (const s of [null, "incall", "ready"]) expect(reloadAdvice({ lineRunning: s !== null, callStatus: s }).text).not.toMatch(/signs back in/);
  });
});
