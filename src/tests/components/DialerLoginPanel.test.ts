import { describe, expect, it } from "vitest";
import { dialerLoginView, type DialerLoginStatus } from "@/components/leads/DialerLoginPanel";

const base: DialerLoginStatus = { agent: true, name: "Cari Mullen", licensed: true, login: null, request: null };
const req = (status: "pending" | "working" | "done" | "failed", detail: string | null = null) =>
  ({ status, detail, requested_at: "2026-12-09T23:00:00Z", done_at: null });

describe("dialer login under a name (Sam 2026-12-09)", () => {
  it("offers Create when licensed with no login", () => {
    expect(dialerLoginView(base).kind).toBe("can_create");
  });
  it("shows the login and its switch when one exists, even after a request", () => {
    const v = dialerLoginView({ ...base, login: { uid: 150, name: "Cari Mullen", allowed: false, actual: "off" }, request: req("done") });
    expect(v).toEqual({ kind: "has_login", text: "Dialer login “Cari Mullen” · Off" });
  });
  it("says it is being made while the Mac works on it", () => {
    expect(dialerLoginView({ ...base, request: req("pending") }).kind).toBe("creating");
    expect(dialerLoginView({ ...base, request: req("working") }).kind).toBe("creating");
  });
  it("made logins are OFF until switched on", () => {
    expect(dialerLoginView({ ...base, request: req("done") }).text).toMatch(/OFF until you switch it on/);
  });
  it("no login for the unlicensed, and a failure shows its reason with Try again", () => {
    expect(dialerLoginView({ ...base, licensed: false }).kind).toBe("not_licensed");
    expect(dialerLoginView({ ...base, request: req("failed", "Login ID CariMullen is taken") }).text).toContain("CariMullen is taken");
  });
});
