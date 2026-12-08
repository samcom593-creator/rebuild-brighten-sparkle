import { describe, expect, it } from "vitest";
import {
  addMonths, averageFor, bucketValue, canShift, changePct, overridesByReport, paceFor, parseMoneyBoard, perHour, periodFor,
  priorPeriod, seriesFor, shiftAnchor, shortClient, totalsBetween, usdCompact, workDays, type MoneyRow,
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
  it("counts Monday to Friday at eight hours", () => {
    expect(workDays("2026-12-01", "2026-12-08")).toBe(6);
    expect(workDays("2026-12-05", "2026-12-06")).toBe(0);
    expect(perHour(4800, "2026-12-01", "2026-12-08")).toBe(100);
    expect(perHour(800, "2026-12-05", "2026-12-06")).toBe(100);
  });
  it("averages finished months only, and plots dollars per hour in the hour view", () => {
    const months = seriesFor(ROWS, "month", "2026-12-08", "2026-12-08");
    const avg = averageFor(months, "month", "gross", "2026-11-03");
    expect(avg).toMatchObject({ label: "Monthly average", value: 1400, basis: "1 month" });
    const december = months[months.length - 1];
    expect(bucketValue(december, "hour", "net")).toBeCloseTo(810 / 48, 6);
    expect(bucketValue(december, "month", "gross")).toBe(1050);
  });
  it("projects a month in progress by work days and leaves a finished one alone", () => {
    const period = periodFor("month", "2026-12-08", "2026-12-08");
    expect(paceFor(600, "month", period)).toBeCloseTo((600 / 6) * 23, 6);
    expect(paceFor(600, "month", periodFor("month", "2026-10-15", "2026-12-08"))).toBeNull();
    expect(changePct(150, 100)).toBe(0.5);
    expect(changePct(150, 0)).toBeNull();
  });
});

describe("overrides", () => {
  it("groups override money by the direct report it comes through, largest first", () => {
    const lines = overridesByReport(ROWS, "2026-12-01", "2026-12-08", { r1: "Riley", r2: "Sam" });
    expect(lines.map((l) => [l.name, l.amount, l.spread, l.lost])).toEqual([["Riley", 300, 25, 40], ["Sam", 100, 10, 0], ["Partner agency", 50, 50, 0]]);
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
