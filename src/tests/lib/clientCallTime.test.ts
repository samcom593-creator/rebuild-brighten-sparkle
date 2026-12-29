import { describe, expect, it } from "vitest";
import { clientCallTime, clientCallTimeText } from "@/lib/clientCallTime";

describe("a callback time, on the client's clock", () => {
  it("catches the two real AM-for-PM call-backs", () => {
    expect(clientCallTime("TX", new Date("2026-12-23T07:46:00Z"))).toEqual({ time: "1:46 AM", ok: false });
    expect(clientCallTime("AZ", new Date("2026-12-25T08:00:00Z"))).toEqual({ time: "1:00 AM", ok: false });
  });
  it("allows 8 AM through 9 PM their time", () => {
    const at = (iso: string) => clientCallTime("LA", new Date(iso))?.ok;
    expect(at("2026-12-29T13:59:00Z")).toBe(false);
    expect(at("2026-12-29T14:00:00Z")).toBe(true);
    expect(at("2026-12-29T18:00:00Z")).toBe(true); // noon
    expect(at("2026-12-30T03:00:00Z")).toBe(true);
    expect(at("2026-12-30T03:01:00Z")).toBe(false);
  });
  it("stays out of the way when the state or the time is unknown", () => {
    expect(clientCallTime(null, new Date())).toBeNull();
    expect(clientCallTime("TX", new Date(""))).toBeNull();
  });
  it("reads plainly", () => {
    expect(clientCallTimeText({ time: "3:00 PM", ok: true })).toBe("3:00 PM for them");
  });
});
