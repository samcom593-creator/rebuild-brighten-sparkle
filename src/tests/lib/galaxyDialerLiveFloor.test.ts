import { describe, expect, it } from "vitest";
import { LIVE_LABEL, liveFloor, liveNeedsLook, type FloorSeat } from "@/lib/galaxyDialer";

const at = Date.parse("2026-12-10T21:40:00Z");
const ago = (sec: number) => new Date(at - sec * 1000).toISOString();
function seat(name: string, status: string, secAgo: number | null): FloorSeat {
  return {
    user_id: name, name, mine: false, dialer_user: name.toLowerCase(), on: true, can_switch: true, campaigns: ["GXWIVET"], states: ["WI"],
    status, status_at: secAgo === null ? null : ago(secAgo), calls_today: 3, talk_today: 60, access_sent_at: null,
  };
}

describe("liveFloor", () => {
  it("lists only signed-in seats, busiest first, longest in a group first", () => {
    const rows = liveFloor([
      seat("Paula", "paused", 30), seat("Wade", "ready", 10), seat("Off", "offline", 5), seat("Cora", "incall", 40),
      seat("Will", "ready", 90), seat("Dina", "dispo", 20), seat("Carl", "incall", 200), seat("Prob", "problem", 5),
    ], at, true);
    expect(rows.map((r) => r.seat.name)).toEqual(["Carl", "Cora", "Dina", "Will", "Wade", "Paula"]);
    expect(rows.map((r) => r.group)).toEqual(["call", "call", "wrap", "wait", "wait", "paused"]);
    expect(rows[0].since).toBe(200);
  });

  it("puts the most active person today first, whatever they are doing this second", () => {
    const rows = liveFloor([
      { ...seat("Quiet", "incall", 40), calls_today: 2, talk_today: 900 },
      { ...seat("Busy", "paused", 30), calls_today: 45, talk_today: 100 },
      { ...seat("Talker", "ready", 30), calls_today: 2, talk_today: 1200 },
    ], at, true);
    expect(rows.map((r) => r.seat.name)).toEqual(["Busy", "Talker", "Quiet"]);
  });

  it("keeps a long pause when the dialer count is fresh, drops old rows when it is not", () => {
    const seats = [seat("Long", "paused", 3600), seat("Talk", "incall", 50 * 60), seat("Now", "ready", 5)];
    expect(liveFloor(seats, at, true).map((r) => r.seat.name)).toEqual(["Talk", "Now", "Long"]);
    expect(liveFloor(seats, at, false).map((r) => r.seat.name)).toEqual(["Now"]);
  });

  it("flags a 10 min pause and a 2 min outcome step, nothing else", () => {
    const byName = Object.fromEntries(liveFloor([seat("P", "paused", 600), seat("S", "saved", 120), seat("W", "ready", 3000), seat("F", "paused", 599)], at, true).map((r) => [r.seat.name, r]));
    expect(liveNeedsLook(byName.P)).toBe(true);
    expect(liveNeedsLook(byName.S)).toBe(true);
    expect(liveNeedsLook(byName.W)).toBe(false);
    expect(liveNeedsLook(byName.F)).toBe(false);
    expect(LIVE_LABEL.wrap).toBe("Saving outcome");
  });
});
