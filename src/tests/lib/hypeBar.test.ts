import { describe, expect, it } from "vitest";
import { compactMoney, eventLine, hypePhase, parseStates, progressPct, readHypeBar } from "@/lib/hypeBar";

// 2026-12-07 is in EST (UTC-5).
const et = (hour: number, minute = 0) => new Date(Date.UTC(2026, 11, 7, hour + 5, minute));

describe("hype bar phases follow the Eastern selling day", () => {
  it("is off overnight", () => { expect(hypePhase(et(7, 59))).toBe("off"); expect(hypePhase(et(23, 0))).toBe("off"); });
  it("runs momentum 8 AM–1 PM", () => { expect(hypePhase(et(8))).toBe("morning"); expect(hypePhase(et(12, 59))).toBe("morning"); });
  it("turns yellow for lunch closing 1–3 PM", () => { expect(hypePhase(et(13))).toBe("lunch"); expect(hypePhase(et(14, 59))).toBe("lunch"); });
  it("pushes 3–7 PM then goes urgent at 7 PM", () => { expect(hypePhase(et(15))).toBe("push"); expect(hypePhase(et(19))).toBe("urgent"); expect(hypePhase(et(22, 59))).toBe("urgent"); });
  it("respects daylight time", () => { expect(hypePhase(new Date(Date.UTC(2026, 6, 7, 17)))).toBe("lunch"); });
});

describe("hype bar copy and numbers", () => {
  it("names the person, never a dollar amount", () => {
    expect(eventLine({ k: "deal", name: "Jontay Taylor", n: 1, at: null })).toBe("Jontay Taylor just closed a deal");
    expect(eventLine({ k: "deal", name: "Edwin Ac-lumor", n: 3, at: null })).toBe("Edwin Ac-lumor has closed 3 deals today");
    expect(eventLine({ k: "hire", name: "Michael Kayembe", n: 3, at: null })).toBe("Michael Kayembe just hired 3 agents");
    expect(eventLine({ k: "hire", name: "Aisha Kebbeh", n: 1, at: null })).not.toMatch(/\$/);
    expect(eventLine({ k: "lead", name: "Jontay Taylor", n: 4, at: null })).toBe("Power-up: Jontay Taylor took #1 today with 4 deals");
  });
  it("formats compact money and clamps progress", () => {
    expect(compactMoney(40_000)).toBe("$40K");
    expect(compactMoney(12_450)).toBe("$12.4K");
    expect(progressPct({ progress: 20_000, goal: 40_000 })).toBe(50);
    expect(progressPct({ progress: 90_000, goal: 40_000 })).toBe(100);
  });
  it("rejects malformed payloads and drops bad events", () => {
    expect(readHypeBar(null)).toBeNull();
    expect(readHypeBar({ progress: 1, goal: 0 })).toBeNull();
    const d = readHypeBar({ progress: 10_000, goal: 40_000, events: [{ k: "deal", name: "A B", n: 1 }, { k: "x", name: "C" }, { k: "hire", name: " " }] });
    expect(d?.events).toEqual([{ k: "deal", name: "A B", n: 1, at: null }]);
    expect(d?.mine).toBeNull();
  });
  it("keeps names and own goals but no agency meter when the server sends none (every login but the owner's)", () => {
    const d = readHypeBar({ progress: null, goal: null, deals: null, scope: "self",
      events: [{ k: "deal", name: "Riley Moss", n: 2 }], mine: { ap: 3000, referrals: 1, hires: 0 } });
    expect(d).not.toBeNull();
    expect(d?.progress).toBeNull();
    expect(d?.goal).toBeNull();
    expect(d?.events).toHaveLength(1);
    expect(d?.mine).toEqual({ ap: 3000, referrals: 1, hires: 0 });
    expect(progressPct(d)).toBe(0);
    // A meter that is sent must still be whole: a goal with no progress hides the strip.
    expect(readHypeBar({ goal: 40_000 })).toBeNull();
  });
});

describe("licensed state parsing", () => {
  it("reads codes and full names in any case", () => {
    expect(parseStates("az, Texas / fl")).toEqual(["AZ", "FL", "TX"]);
    expect(parseStates("New York and new jersey, WV")).toEqual(["NJ", "NY", "WV"]);
    expect(parseStates("West Virginia")).toEqual(["WV"]);
    expect(parseStates("none yet")).toEqual([]);
  });
});
