import { describe, expect, it } from "vitest";
import { seatDay, type FloorSeat } from "@/lib/galaxyDialer";

const seat = (over: Partial<FloorSeat> = {}): FloorSeat => ({
  user_id: "u", name: "Agent", mine: false, dialer_user: "agent", on: true, can_switch: true, campaigns: [], states: [],
  status: "ready", status_at: null, calls_today: 0, talk_today: 0, access_sent_at: null, ...over,
});

describe("seatDay", () => {
  it("is empty before the dialer has numbers for the seat", () => {
    expect(seatDay(seat())).toEqual({ perHour: null, signedIn: 0, split: [], chips: [] });
  });

  it("works out calls per hour and the time split from the dialer's own numbers", () => {
    const day = seatDay(seat({ time_today: { calls: 60, pause: 600, wait: 900, talk: 1500, dispo: 560, dead: 40 } }));
    expect(day.signedIn).toBe(3600);
    expect(day.perHour).toBe(60);
    expect(day.split.map((p) => [p.key, p.pct])).toEqual([["talk", 41.7], ["wait", 25], ["dispo", 16.7], ["pause", 16.7]]);
  });

  it("gives no rate under ten minutes signed in", () => {
    expect(seatDay(seat({ time_today: { calls: 5, pause: 0, wait: 200, talk: 100, dispo: 50, dead: 0 } })).perHour).toBeNull();
  });

  it("names sales, talks, call-backs and cut-off calls", () => {
    const chips = seatDay(seat({ sales_today: 1, talks_today: 3, callbacks_today: 2, cut_today: 1 })).chips;
    expect(chips).toEqual([
      { tone: "win", text: "1 sale" },
      { tone: "plain", text: "3 talks of 1 min+" },
      { tone: "plain", text: "2 call-backs set" },
      { tone: "warn", text: "1 call cut off" },
    ]);
  });

  it("flags a slow outcome step and a mostly paused day", () => {
    const chips = seatDay(seat({ time_today: { calls: 50, pause: 2000, wait: 663, talk: 800, dispo: 1500, dead: 37 } })).chips.map((c) => c.text);
    expect(chips).toContain("Slow outcomes: 25m on the outcome step");
    expect(chips).toContain("Paused 40% of the time");
  });
});
