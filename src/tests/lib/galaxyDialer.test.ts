import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DIALER_AGENT_URL, DIALER_FRAME_ALLOW, DIALER_ORIGIN, campaignLabel, dialerLoginFields, postDialerLogin } from "@/lib/galaxyDialer";

describe("galaxyDialer", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows agents a state name, not a campaign id", () => {
    expect(campaignLabel("GXAZ")).toBe("Arizona");
    expect(campaignLabel("GXSC")).toBe("South Carolina");
    expect(campaignLabel("GXTEST")).toBe("Test line");
    expect(campaignLabel("OTHER")).toBe("OTHER");
  });

  it("builds the dialer's own sign-in fields", () => {
    expect(dialerLoginFields({ login: "a1", pass: "p1" }, "GXAZ", { width: 1200.4, height: 800.6 })).toEqual({
      DB: "0", JS_browser_height: "801", JS_browser_width: "1200", VD_login: "a1", VD_pass: "p1", VD_campaign: "GXAZ",
    });
  });

  it("posts the sign-in into the frame and leaves no form or password behind", () => {
    let seen: { method: string; action: string; target: string; names: string[] } | null = null;
    vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
      seen = { method: this.method, action: this.action, target: this.target, names: [...this.querySelectorAll("input")].map((i) => i.name) };
    });
    postDialerLogin("frame-x", dialerLoginFields({ login: "a1", pass: "secret-pass" }, "GXTEST", { width: 10, height: 10 }));
    expect(seen).toEqual({ method: "post", action: DIALER_AGENT_URL, target: "frame-x", names: ["DB", "JS_browser_height", "JS_browser_width", "VD_login", "VD_pass", "VD_campaign"] });
    expect(DIALER_AGENT_URL).not.toContain("secret-pass");
    expect(document.querySelector("form")).toBeNull();
    expect(document.body.innerHTML).not.toContain("secret-pass");
  });

  // Without this header entry the framed browser phone is refused the microphone (measured 2026-12-08, MP-311).
  it("the portal's microphone policy names the dialer origin, and the frame asks only for that origin", () => {
    const vercel = JSON.parse(readFileSync(resolve(process.cwd(), "vercel.json"), "utf8")) as { headers: { headers: { key: string; value: string }[] }[] };
    const policies = vercel.headers.flatMap((h) => h.headers).filter((h) => h.key === "Permissions-Policy").map((h) => h.value);
    expect(policies.length).toBeGreaterThan(0);
    for (const value of policies) expect(value).toMatch(new RegExp(`microphone=\\(self "${DIALER_ORIGIN.replace(/[.]/g, "\\.")}"\\)`));
    expect(DIALER_FRAME_ALLOW).toBe(`microphone ${DIALER_ORIGIN}; autoplay ${DIALER_ORIGIN}`);
  });
});
