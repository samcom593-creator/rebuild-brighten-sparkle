import { describe, expect, it } from "vitest";
import { deltaPct, hourLabel, money, readToday, talkTime, type DialerAnalytics } from "@/lib/galaxyDialerAnalytics";
import { dialerCommandFields } from "@/lib/galaxyDialer";

const base: DialerAnalytics = {
  as_of: "2026-12-09T20:00:00Z", today: "2026-12-09", days: 14,
  today_row: { d: "2026-12-09", dials: 1058, convos: 51, talk_s: 7200, dialers: 5, deals: 5, ap: 7574 },
  baseline: { dials: 1700, convos: 140, dialers: 11, deals: 13, ap: 19500, talk_s: 30000, dials_sofar: 1650 },
  by_day: [], hours: [],
  agents: [
    { key: "a", agent_id: "a", name: "Zach", dials: 400, convos: 20, talk_s: 3000, days_active: 1, last_dial: null, dials_today: 399, convos_today: 20, deals: 0, ap: 0, deals_today: 0, close_rate: 0, convo_rate: 0.05, ap_per_hour: 0 },
  ],
  sellers_not_dialing: [{ name: "Jontay", deals: 2, ap: 3000 }],
  missing_today: ["Danon", "Edwin", "Leslie"],
  first_dial_today: "2026-12-09T16:57:00Z", // 9:57 AM Phoenix
};

describe("readToday", () => {
  it("calls a slow day behind and names what was different", () => {
    const r = readToday(base);
    expect(r.verdict).toBe("behind");
    expect(r.headline).toMatch(/^Behind\. 1,058 dials/);
    expect(r.what.join(" ")).toContain("5 people dialing. A normal day has 11.");
    expect(r.what.join(" ")).toContain("First dial of the day at 9:57 AM");
    expect(r.what.join(" ")).toContain("Danon, Edwin, Leslie");
    expect(r.what.join(" ")).toContain("Jontay");
    expect(r.what.join(" ")).toContain("Zach (399)");
    expect(r.fix[0]).toContain("missing regulars");
  });
  it("is quiet before the first dial", () => {
    const r = readToday({ ...base, today_row: null, first_dial_today: null });
    expect(r.verdict).toBe("quiet");
    expect(r.fix.join(" ")).toContain("Danon");
  });
  it("is ahead when today beats a normal day's pace", () => {
    const r = readToday({ ...base, today_row: { ...base.today_row!, dials: 1900, convos: 160, dialers: 12 }, first_dial_today: "2026-12-09T13:05:00Z", missing_today: [], sellers_not_dialing: [], agents: [] });
    expect(r.verdict).toBe("ahead");
    expect(r.what.join(" ")).not.toContain("First dial");
    expect(r.fix).toEqual(["Keep the floor on. Nothing here needs fixing right now."]);
  });
});

describe("formatting", () => {
  it("money, talk time, deltas, hours", () => {
    expect(money(7574.4)).toBe("$7,574");
    expect(talkTime(7345)).toBe("2h 2m");
    expect(talkTime(2820)).toBe("47m");
    expect(deltaPct(63, 100)).toBe(-37);
    expect(deltaPct(5, 0)).toBeNull();
    expect(hourLabel(6)).toBe("6a");
    expect(hourLabel(12)).toBe("12p");
    expect(hourLabel(17)).toBe("5p");
  });
});

describe("three-way commands", () => {
  const s = { login: "x", pass: "y" };
  it("rings a teammate with the customer still on, ten digits only", () => {
    const f = dialerCommandFields(s, { fn: "bring_in", phone: "+1 (602) 555-0101" });
    expect(f.function).toBe("transfer_conference");
    expect(f.value).toBe("DIAL_WITH_CUSTOMER");
    expect(f.phone_number).toBe("6025550101");
  });
  it("drops the helper or hands off", () => {
    expect(dialerCommandFields(s, { fn: "drop_helper" }).value).toBe("HANGUP_XFER");
    expect(dialerCommandFields(s, { fn: "leave_3way" }).value).toBe("LEAVE_3WAY_CALL");
  });
});
