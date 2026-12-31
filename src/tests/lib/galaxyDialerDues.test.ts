import { describe, expect, it } from "vitest";
import { cashAppLink, duesLine, lastPayDay, needsPayment, ownerDuesText, seatOffText, stopText } from "@/lib/galaxyDialerDues";

describe("Galaxy Dialer dues", () => {
  it("builds a Cash App link only from a real tag", () => {
    expect(cashAppLink("$SamJames", 18500)).toBe("https://cash.app/$SamJames/185");
    expect(cashAppLink("", 18500)).toBeNull();
    expect(cashAppLink("bad tag!", 18500)).toBeNull();
  });
  it("names the last day to pay in Phoenix time", () => {
    expect(lastPayDay("2026-12-15T07:00:00+00:00")).toBe("Mon, Dec 14");
  });
  it("asks for payment only when owed", () => {
    expect(needsPayment({ seat: true, paid: "none" })).toBe(true);
    expect(needsPayment({ seat: true, paid: "rejected" })).toBe(true);
    expect(needsPayment({ seat: true, paid: "claimed" })).toBe(false);
    expect(needsPayment({ seat: true, paid: "none", free_reason: "new" })).toBe(false);
  });
  it("says where the agent stands", () => {
    expect(duesLine({ seat: true, free_reason: "new", free_until: "2026-12-22", amount_cents: 18500 })).toBe("Free until Dec 22 (your first 30 days). Then $185 a week.");
    expect(duesLine({ seat: true, paid: "claimed" })).toMatch(/Waiting for Sam/);
    expect(stopText("seven_days_no_sale")).toBe("7 dialing days with no sale.");
    expect(stopText("no_sale_yesterday")).toBe("A dialing day with no sale after your first 20 days. Your next posted sale turns it back on.");
    expect(stopText("no_sale_yesterday")).not.toMatch(/Sam switched/);
  });
  it("does not promise the seat back for a sale already posted while dues are open", () => {
    const off = { seat: true, on: false, off_reason: "no_sale_yesterday", free_reason: null, streak: 0 } as const;
    expect(seatOffText({ ...off, paid: "claimed" })).toBe("Your sale counted. It comes back on when Sam confirms this week's payment.");
    expect(seatOffText({ ...off, paid: "none" })).toMatch(/^Your sale counted/);
    expect(seatOffText({ ...off, streak: 1, paid: "claimed" })).toBe(stopText("no_sale_yesterday"));
    expect(seatOffText({ ...off, paid: "verified" })).toBe(stopText("no_sale_yesterday"));
    expect(seatOffText({ ...off, off_reason: "unpaid", paid: "claimed" })).toBe(stopText("unpaid"));
  });
  it("gives the owner one line per seat", () => {
    const base = { user_id: "u", name: "A", on: true, off_reason: null, day_n: 40, free_reason: null, free_until: null, ip_30d: 0, activation: 0, last_sale_on: null, streak: 2, week_start: "2026-12-07", due_at: "2026-12-08T07:00:00+00:00", block: null } as const;
    expect(ownerDuesText({ ...base, paid: "verified" })).toEqual({ text: "Paid this week · 2 dialing days since a sale", tone: "live" });
    expect(ownerDuesText({ ...base, on: false, off_reason: "unpaid", paid: "none" }).tone).toBe("flag");
    expect(ownerDuesText({ ...base, on: false, off_reason: "no_sale_yesterday", streak: 0, paid: "claimed" })).toEqual({ text: "Off: sold since, says paid, verify to turn on", tone: "flag" });
  });
});
