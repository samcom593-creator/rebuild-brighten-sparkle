import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { cashAppLink, duesLine, lastPayDay, needsPayment, ownerDuesText, pausedText, stopText } from "@/lib/galaxyDialerDues";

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
  });
  it("gives the owner one line per seat", () => {
    const base = { user_id: "u", name: "A", on: true, off_reason: null, day_n: 40, free_reason: null, free_until: null, ip_30d: 0, activation: 0, last_sale_on: null, streak: 2, week_start: "2026-12-07", due_at: "2026-12-08T07:00:00+00:00", block: null } as const;
    expect(ownerDuesText({ ...base, paid: "verified" })).toEqual({ text: "Paid this week · 2 dialing days since a sale", tone: "live" });
    expect(ownerDuesText({ ...base, on: false, off_reason: "unpaid", paid: "none" }).tone).toBe("flag");
    // 20261211170000 added this block; the owner reads it instead of "Sam switched their seat off."
    expect(ownerDuesText({ ...base, on: false, off_reason: "no_sale_yesterday", paid: "none" }).text).toBe("Off: Dialed yesterday with no sale.");
  });
  it("tells an agent their seat is paused and how to get it back, never a no-sale reason (Sam 2026-12-18)", () => {
    for (const reason of ["first_week_no_sale", "seven_days_no_sale", "no_sale_yesterday", "manual"]) {
      expect(pausedText(reason)).toEqual({ head: "Your seat is paused.", ask: true });
    }
    expect(pausedText("unpaid")).toEqual({ head: "Your seat is paused until this week's dues are verified.", ask: false });
  });
  it("keeps the days-since-a-sale counter and stop reasons off the agent's card", () => {
    const src = readFileSync("src/components/dialer/GalaxyDialerDues.tsx", "utf8");
    const agentCard = src.slice(src.indexOf("export function GalaxyDialerDues"), src.indexOf("export function GalaxyDialerOwnerDues"));
    expect(agentCard).not.toMatch(/stopText|since your last sale|dialing days|streak|no sale|seat is off/i);
  });
});
