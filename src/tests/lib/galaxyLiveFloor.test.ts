import { describe, expect, it } from "vitest";
import { callClock, callState, onCall, statusWord, type FloorSeat } from "@/components/dialer/GalaxyLiveFloor";

const seat = (over: Partial<FloorSeat>): FloorSeat => ({
  dialer_user: "x", name: "X", status: "INCALL", call_started_at: null, lead_state: null, lead_first: null, lead_city: null, campaign: null, ...over,
});

describe("live floor", () => {
  it("shows the lead's state, else the campaign's", () => {
    expect(callState(seat({ lead_state: "tx", campaign: "GXOHVET" }))).toBe("TX");
    expect(callState(seat({ lead_state: null, campaign: "GXOHVET" }))).toBe("OH");
    expect(callState(seat({ lead_state: "Texas", campaign: "GXWIGEN" }))).toBe("WI");
    expect(callState(seat({ campaign: "GXTEST" }))).toBeNull();
    expect(callState(seat({}))).toBeNull();
  });
  it("counts the call time from its start", () => {
    const start = new Date(Date.UTC(2026, 11, 11, 18, 0, 0)).toISOString();
    expect(callClock(start, Date.UTC(2026, 11, 11, 18, 3, 7))).toBe("3:07");
    expect(callClock(null, Date.now())).toBe("");
  });
  it("names statuses in plain words and knows who is on a call", () => {
    expect(statusWord("INCALL")).toBe("On a call");
    expect(statusWord("READY")).toBe("Waiting for a call");
    expect(statusWord(null)).toBe("Signed in");
    expect(onCall(seat({ status: "incall" }))).toBe(true);
    expect(onCall(seat({ status: "PAUSED" }))).toBe(false);
  });
});
