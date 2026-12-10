import { describe, expect, it } from "vitest";
import {
  addMonths, advanceText, averageFor, fullYearRows, bucketValue, canShift, changePct, changeText, overridesByReport, overridesBySeller, paceFor, paceSeries, parseMoneyBoard, perHour, periodFor,
  priorPeriod, rateFor, seriesFor, shiftAnchor, shortClient, totalsBetween, usdCompact, workDays, type MoneyRow,
} from "@/lib/moneyBoard";

const row = (d: string, kind: MoneyRow["kind"], amount: number, extra: Partial<MoneyRow> = {}): MoneyRow =>
  ({ d, kind, seller: "s1", via: null, n: 1, ap: amount * 2, rate: 50, amount, ...extra });

const ROWS: MoneyRow[] = [
  row("2026-11-03", "direct", 1000),
  row("2026-11-20", "override", 400, { via: "r1", seller: "s2", rate: 25 }),
  row("2026-12-01", "direct", 600),
  row("2026-12-02", "override", 300, { via: "r1", seller: "s2", rate: 25 }),
  row("2026-12-02", "override", 100, { via: "r2", seller: "s3", rate: 10 }),
  row("2026-12-04", "gap", 50, { via: "r3", seller: null }),
  row("2026-12-05", "cb_direct", 200),
  row("2026-12-05", "cb_override", 40, { via: "r1", seller: "s2" }),
];

describe("money board payload", () => {
  it("keeps well-formed lines and drops the rest", () => {
    const data = parseMoneyBoard({
      ok: true, as_of: "2026-12-08", first_day: "2026-11-03", viewing_other: false,
      agent: { id: "a", name: "Pat", pct: 85, pct_used: 85, provenance: "admin_ui", ethos_level: "Level 17", sheet_level: null, licensed: true, ethos_contract: true, referral_lane: false, downline: 3 },
      rows: [["2026-12-01", "direct", "s1", null, 2, 2400, 85, 2040], ["bad-date", "direct", null, null, 1, 1, 1, 1], ["2026-12-01", "mystery", null, null, 1, 1, 1, 1], "nope"],
      people: { s1: "Pat", x: 4 },
      recent: [{ d: "2026-12-01", kind: "direct", client: "Jordan Miles", ap: 1200, rate: 85, amount: 1020, state: "paid" }, { d: "2026-12-01", kind: "gap" }],
    });
    expect(data?.rows).toEqual([{ d: "2026-12-01", kind: "direct", seller: "s1", via: null, n: 2, ap: 2400, rate: 85, amount: 2040 }]);
    expect(data?.people).toEqual({ s1: "Pat" });
    expect(data?.recent).toHaveLength(1);
    expect(data?.agent.pctUsed).toBe(85);
  });
  it("returns null when the server says there is no agent record", () => {
    expect(parseMoneyBoard({ ok: false, reason: "no_agent_record" })).toBeNull();
    expect(parseMoneyBoard(null)).toBeNull();
  });

  it("reads the owner's unbacked later months, and nothing when the server sent none", () => {
    const base = { ok: true, as_of: "2026-12-08", agent: { id: "a", pct: 125, pct_used: 125 }, rows: [], people: {}, recent: [] };
    expect(parseMoneyBoard({ ...base, unbacked: { policies: 233, month: 4374.45, year: 34877.3, seen_in_force: 86, seen_known: 278 } })?.unbacked)
      .toEqual({ policies: 233, month: 4374.45, year: 34877.3, seenInForce: 86, seenKnown: 278 });
    // An agent's payload carries null; an owner with nothing unbacked carries zeros. Neither shows a note.
    expect(parseMoneyBoard(base)?.unbacked).toBeNull();
    expect(parseMoneyBoard({ ...base, unbacked: null })?.unbacked).toBeNull();
    expect(parseMoneyBoard({ ...base, unbacked: { policies: 0, month: 0, year: 0, seen_in_force: 86, seen_known: 278 } })?.unbacked).toBeNull();
  });
  it("carries the advance length only when the server sent one, and keeps later-month lines", () => {
    const board = (agent: Record<string, unknown>) => parseMoneyBoard({
      ok: true, as_of: "2026-12-08", agent: { id: "a", pct: 80, pct_used: 80, ...agent },
      rows: [["2026-12-03", "direct_trail", "a", null, 1, 1200, 80, 80], ["2026-12-03", "override_trail", "s2", "r1", 1, 2000, 20, 33.33]], people: {}, recent: [],
    });
    expect(board({ advance_months: 9 })?.agent.advanceMonths).toBe(9);
    // An agent's payload has no such key. Anything that is not a real month count reads as absent too.
    expect(board({})?.agent.advanceMonths).toBeNull();
    for (const bad of ["6", 0, 13, null, true]) expect(board({ advance_months: bad })?.agent.advanceMonths).toBeNull();
    expect(board({})?.rows.map((r) => r.kind)).toEqual(["direct_trail", "override_trail"]);
  });
  it("uses the 60% starting rate when no rate is on file", () => {
    const data = parseMoneyBoard({ ok: true, as_of: "2026-12-08", agent: { id: "a", pct: null }, rows: [], people: {}, recent: [] });
    expect(data?.agent.pct).toBeNull();
    expect(data?.agent.pctUsed).toBe(60);
  });
});

describe("money totals", () => {
  it("adds direct, overrides and the partner gap, and takes chargebacks out of the net only", () => {
    const t = totalsBetween(ROWS, "2026-12-01", "2026-12-08");
    expect(t.direct).toBe(600);
    expect(t.override).toBe(450);
    expect(t.gross).toBe(1050);
    expect(t.chargebacks).toBe(240);
    expect(t.net).toBe(810);
    expect(t.deals).toBe(1);
  });
  it("counts later-month lines as money in their lane, never as another deal or its premium", () => {
    const rows = [...ROWS, row("2026-12-03", "direct_trail", 80, { ap: 2000 }), row("2026-12-03", "override_trail", 30, { via: "r1", seller: "s2", rate: 25, ap: 4000 })];
    const before = totalsBetween(ROWS, "2026-12-01", "2026-12-08");
    const t = totalsBetween(rows, "2026-12-01", "2026-12-08");
    expect([t.direct, t.override, t.gross, t.net]).toEqual([680, 480, 1160, 920]);
    expect([t.directLater, t.overrideLater]).toEqual([80, 30]);
    expect([t.deals, t.ownAp, t.teamAp]).toEqual([before.deals, before.ownAp, before.teamAp]);
    expect([before.directLater, before.overrideLater]).toEqual([0, 0]);
  });
  it("counts paid and pending referrals on the board, split apart, and keeps would-have-paid out of it", () => {
    const t = totalsBetween([row("2026-12-01", "referral", 100), row("2026-12-02", "referral_pending", 100), row("2026-12-02", "would_pay", 840)], "2026-12-01", "2026-12-08");
    expect(t.gross).toBe(200);
    expect(t.referral).toBe(100);
    expect(t.referralPending).toBe(100);
    expect(t.wouldPay).toBe(840);
    expect(t.deals).toBe(2);
  });
  it("every view adds up to the same lines", () => {
    const months = seriesFor(ROWS, "month", "2026-12-08", "2026-12-08");
    const days = seriesFor(ROWS, "day", "2026-12-08", "2026-12-08");
    const december = totalsBetween(ROWS, "2026-12-01", "2026-12-08");
    expect(months[months.length - 1].totals.gross).toBe(december.gross);
    expect(days.reduce((s, b) => s + b.totals.gross, 0)).toBe(totalsBetween(ROWS, "2026-11-09", "2026-12-08").gross);
    expect(months.reduce((s, b) => s + b.totals.net, 0)).toBe(totalsBetween(ROWS, "2026-01-01", "2026-12-08").net);
  });
});

describe("money periods", () => {
  it("stops a period in progress at today and compares it to the same days of the one before", () => {
    const period = periodFor("month", "2026-12-08", "2026-12-08");
    expect(period).toMatchObject({ start: "2026-12-01", end: "2026-12-08", partial: true });
    expect(priorPeriod("month", period)).toMatchObject({ start: "2026-11-01", end: "2026-11-08" });
    const done = periodFor("month", "2026-10-15", "2026-12-08");
    expect(done).toMatchObject({ start: "2026-10-01", end: "2026-10-31", partial: false });
    expect(priorPeriod("month", done)).toMatchObject({ start: "2026-09-01", end: "2026-09-30" });
    const year = periodFor("year", "2026-12-08", "2026-12-08");
    expect(priorPeriod("year", year)).toMatchObject({ start: "2025-01-01", end: "2025-12-08" });
    expect(priorPeriod("day", periodFor("day", "2026-12-01", "2026-12-08"))).toMatchObject({ start: "2026-11-30", end: "2026-11-30" });
  });
  it("never steps past today or before the first line", () => {
    expect(shiftAnchor("month", "2026-12-08", 1, "2026-12-08", "2026-11-03")).toBe("2026-12-08");
    expect(canShift("month", "2026-12-08", 1, "2026-12-08", "2026-11-03")).toBe(false);
    expect(canShift("month", "2026-12-08", -1, "2026-12-08", "2026-11-03")).toBe(true);
    expect(canShift("month", "2026-11-08", -1, "2026-12-08", "2026-11-03")).toBe(false);
    expect(shiftAnchor("day", "2026-12-08", 1, "2026-12-08", null)).toBe("2026-12-08");
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
  });
  it("draws 30 days, 12 months, or January to December with future months marked", () => {
    expect(seriesFor(ROWS, "day", "2026-12-08", "2026-12-08")).toHaveLength(30);
    const months = seriesFor(ROWS, "hour", "2026-12-08", "2026-12-08");
    expect(months.map((b) => b.short)).toEqual(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]);
    const year = seriesFor(ROWS, "year", "2026-06-10", "2026-06-10");
    expect(year.filter((b) => b.future)).toHaveLength(6);
  });
});

describe("per hour, averages and pace", () => {
  const TODAY = "2026-12-08"; const FIRST = "2026-11-03";
  it("counts Monday to Friday at eight hours, and never an hour before the first day", () => {
    expect(workDays("2026-12-01", "2026-12-08")).toBe(6);
    expect(workDays("2026-12-05", "2026-12-06")).toBe(0);
    expect(perHour(4800, "2026-12-01", "2026-12-08")).toBe(100);
    expect(perHour(800, "2026-12-05", "2026-12-06")).toBe(100);
    expect(perHour(4800, "2026-01-01", "2026-12-08", "2026-12-01")).toBe(100);
  });
  it("rates a finished month on its own hours and the month in progress on the last 30 days", () => {
    const december = rateFor(ROWS, "month", periodFor("month", TODAY, TODAY), TODAY, FIRST, "gross");
    // Nov 9 to Dec 8: 22 work days; the Nov 20 override is inside the window.
    expect(december).toMatchObject({ amount: 1450, days: 22, hours: 176, start: "2026-11-09", label: "last 30 days", phrase: "in the last 30 days" });
    expect(december.value).toBeCloseTo(1450 / 176, 6);
    const november = rateFor(ROWS, "hour", periodFor("month", "2026-11-15", TODAY), TODAY, FIRST, "gross");
    // The first deal was Nov 3, so November is 20 work days, not 21.
    expect(november).toMatchObject({ amount: 1400, hours: 160, label: "November 2026", phrase: "in November 2026" });
    expect(rateFor(ROWS, "month", periodFor("month", TODAY, TODAY), TODAY, "2026-12-01", "gross")).toMatchObject({ amount: 1050, hours: 48 });
  });
  it("rates the year from the first day, and a single day on the 30 days ending there", () => {
    const year = rateFor(ROWS, "year", periodFor("year", TODAY, TODAY), TODAY, FIRST, "gross");
    expect(year).toMatchObject({ amount: 2450, days: 26, label: "since Nov 3", phrase: "since Nov 3" });
    expect(rateFor(ROWS, "year", periodFor("year", TODAY, TODAY), TODAY, "2025-06-01", "gross").label).toBe("2026 so far");
    expect(rateFor(ROWS, "day", periodFor("day", "2026-12-02", TODAY), TODAY, FIRST, "gross")).toMatchObject({ start: "2026-11-03", label: "30 days to Dec 2" });
    expect(rateFor(ROWS, "day", periodFor("day", TODAY, TODAY), TODAY, FIRST, "gross").label).toBe("last 30 days");
  });
  it("averages full finished months only, and plots the same hourly rate the headline shows", () => {
    const months = seriesFor(ROWS, "month", TODAY, TODAY, FIRST);
    expect(averageFor(months, "month", "gross", FIRST)).toMatchObject({ label: "Monthly average", value: 1400, basis: "1 full month" });
    // Started on the 20th: November is the only finished month, so it still counts, but is not called full.
    expect(averageFor(months, "month", "gross", "2026-11-20")).toMatchObject({ value: 1400, basis: "1 month" });
    expect(averageFor(months, "hour", "gross", FIRST)).toMatchObject({ label: "Average per hour", value: 1400 / 160 });
    const [november, december] = months.slice(-2);
    expect(bucketValue(november, "hour", "gross")).toBeCloseTo(1400 / 160, 6);
    expect(bucketValue(december, "hour", "net")).toBeCloseTo(1210 / 176, 6);
    expect(bucketValue(december, "month", "gross")).toBe(1050);
    // A month before the first day has no rate at all, not a share of somebody else's hours.
    expect(bucketValue(months[0], "hour", "gross")).toBe(0);
  });
  it("projects a month in progress at the last-30-day pace and leaves a finished one alone", () => {
    const period = periodFor("month", TODAY, TODAY);
    // $1,050 in, plus 17 work days left at $1,450 over the last 22 work days.
    expect(paceFor(ROWS, "month", period, FIRST, "gross")).toBeCloseTo(1050 + 17 * (1450 / 22), 6);
    expect(paceFor(ROWS, "month", periodFor("month", "2026-10-15", TODAY), FIRST, "gross")).toBeNull();
    expect(paceFor(ROWS, "day", periodFor("day", TODAY, TODAY), FIRST, "gross")).toBeNull();
    expect(changePct(150, 100)).toBe(0.5);
    expect(changePct(150, 0)).toBeNull();
  });
  it("draws the month as a running total that finishes where the pace figure says", () => {
    const pace = paceSeries(ROWS, TODAY, FIRST, "gross");
    const perDay = 1450 / 22;
    expect(pace.month).toBeCloseTo(paceFor(ROWS, "month", periodFor("month", TODAY, TODAY), FIRST, "gross") as number, 6);
    expect([pace.soFar, pace.yearSoFar, pace.lastMonth, pace.lastMonthToDate, pace.workDaysLeft, pace.rateDays]).toEqual([1050, 2450, 1400, 1000, 17, 22]);
    expect(pace.perWorkDay).toBeCloseTo(perDay, 6);
    expect(pace.year).toBeCloseTo(2450 + 17 * perDay, 6);
    expect(pace.nextYear).toBeCloseTo(workDays("2026-12-09", "2027-12-08") * perDay, 6);
    expect(pace.points).toHaveLength(31);
    // Day 1: only what is in. Today: both lines meet. The last day: the projection alone; November has no 31st.
    expect(pace.points[0]).toEqual({ d: "2026-12-01", day: 1, actual: 600, projected: null, before: 0 });
    expect(pace.points[7]).toEqual({ d: "2026-12-08", day: 8, actual: 1050, projected: 1050, before: 1000 });
    expect(pace.points[29].before).toBe(1400);
    expect(pace.points[30].actual).toBeNull();
    expect(pace.points[30].before).toBeNull();
    expect(pace.points[30].projected).toBeCloseTo(pace.month, 6);
    // Weekends add nothing to the projection: Friday the 11th through Sunday the 13th is flat.
    expect(pace.points[12].projected).toBeCloseTo(pace.points[10].projected as number, 6);
    expect(pace.parts.own + pace.parts.override).toBeCloseTo(pace.month, 6);
    expect(pace.parts.chargebacks).toBe(0);
    expect([pace.monthLabel, pace.monthShort, pace.lastMonthLabel, pace.lastMonthShort, pace.yearLabel]).toEqual(["December 2026", "Dec", "November 2026", "Nov", "2026"]);
  });
  it("paces after chargebacks on the same lines, and stops projecting on the last day of the month", () => {
    const net = paceSeries(ROWS, TODAY, FIRST, "net");
    expect(net.soFar).toBe(810);
    expect(net.month).toBeCloseTo(paceFor(ROWS, "month", periodFor("month", TODAY, TODAY), FIRST, "net") as number, 6);
    expect(net.parts.own + net.parts.override - net.parts.chargebacks).toBeCloseTo(net.month, 6);
    expect(net.points[7].actual).toBe(810);
    const done = paceSeries(ROWS, "2026-11-30", FIRST, "gross");
    expect([done.soFar, done.month, done.workDaysLeft]).toEqual([1400, 1400, 0]);
    expect(done.points).toHaveLength(30);
    expect(done.points[29]).toMatchObject({ actual: 1400, projected: 1400 });
  });
  it("compares in percent while a percent means something, and in dollars once it does not", () => {
    expect(changeText(150, 100)).toBe("+50%");
    expect(changeText(50, 100)).toBe("-50%");
    expect(changeText(858, 100)).toBe("+$758");
    expect(changeText(150, 0)).toBe("+$150");
    expect(changeText(500, 0, "/hr")).toBe("+$500/hr");
    expect(changeText(0, 0)).toBeNull();
  });
});

describe("overrides", () => {
  it("groups override money by the direct report it comes through, largest first", () => {
    const lines = overridesByReport(ROWS, "2026-12-01", "2026-12-08", { r1: "Riley", r2: "Sam" });
    expect(lines.map((l) => [l.name, l.amount, l.spread, l.lost])).toEqual([["Riley", 300, 25, 40], ["Sam", 100, 10, 0], ["Partner agency", 50, 50, 0]]);
    expect(lines.map((l) => l.partner)).toEqual([false, false, true]);
  });
  it("adds later-month override money to its direct report and seller without counting the deal twice", () => {
    const rows = [...ROWS, row("2026-12-03", "override_trail", 30, { via: "r1", seller: "s2", rate: 25, ap: 4000 })];
    const riley = overridesByReport(rows, "2026-12-01", "2026-12-08", { r1: "Riley" })[0];
    expect([riley.amount, riley.later, riley.deals, riley.ap, riley.spread]).toEqual([330, 30, 1, 600, 25]);
    const seller = overridesBySeller(rows, "2026-12-01", "2026-12-08", { s2: "Sky" })[0];
    expect([seller.name, seller.amount, seller.later, seller.deals, seller.ap]).toEqual(["Sky", 330, 30, 1, 600]);
  });
});

describe("wording", () => {
  it("shortens a client to a first name and an initial, and money to a tight figure", () => {
    expect(shortClient("Jordan Avery Miles")).toBe("Jordan M.");
    expect(shortClient("  ")).toBe("Client");
    expect(usdCompact(1_240_000)).toBe("$1.2M");
    expect(usdCompact(48_300)).toBe("$48.3K");
    expect(usdCompact(950)).toBe("$950");
  });
});

describe("full first year (Sam, 2026-12-09)", () => {
  const rows: MoneyRow[] = [
    { d: "2026-12-01", kind: "direct", seller: "a", via: null, n: 1, ap: 1200, rate: 80, amount: 480 },
    { d: "2026-12-02", kind: "override", seller: "s", via: "r", n: 1, ap: 2000, rate: 20, amount: 200 },
    { d: "2026-12-03", kind: "direct_trail", seller: "a", via: null, n: 1, ap: 1200, rate: 80, amount: 80 },
    { d: "2026-12-04", kind: "cb_direct", seller: "a", via: null, n: 1, ap: 600, rate: 80, amount: 240 },
    { d: "2026-12-05", kind: "referral", seller: "a", via: null, n: 1, ap: 900, rate: 100, amount: 100 },
  ];
  it("prices every line at premium x rate, drops later months (already in the year) and leaves referrals alone", () => {
    const full = fullYearRows(rows);
    expect(full.map((r) => [r.kind, r.amount])).toEqual([["direct", 960], ["override", 400], ["cb_direct", 480], ["referral", 100]]);
    const t = totalsBetween(full, "2026-12-01", "2026-12-31");
    expect([t.direct, t.override, t.chargebacks, t.referral, t.deals]).toEqual([960, 400, 480, 100, 2]);
  });
  it("labels the advance without its length unless the owner's panel passes one", () => {
    expect(advanceText(760)).toBe("Advance $760");
    expect(advanceText(-240)).toBe("Advance -$240");
    expect(advanceText(1125, 9)).toBe("9-mo advance $1,125");
  });
});
