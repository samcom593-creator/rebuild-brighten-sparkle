import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FIELD_GUIDE } from "@/lib/onboardingMedia";

/**
 * Sam 2026-12-09 and 2026-12-17: no dialer how-to for agents, and ReadyMode is closed. "Your first Galaxy shift"
 * used to spend 14 seconds in ReadyMode (Break, Ready, Phone Status). The 2026-12-19 cut removes that walkthrough
 * and the "Go back to Break" line, so the film, its captions and its card copy match what agents do today.
 */
const publicFile = (url: string) => `public${url.split("?")[0]}`;

describe("first-shift field guide has no old-dialer walkthrough", () => {
  it("plays the 2026-12-19 cut with matching captions and poster on disk", () => {
    expect(FIELD_GUIDE.src).toContain("/media/agent-training/2026-12-19/field-guide.mp4");
    for (const url of [FIELD_GUIDE.src, FIELD_GUIDE.poster, FIELD_GUIDE.captions]) expect(existsSync(publicFile(url))).toBe(true);
    expect(FIELD_GUIDE.durationLabel).toBe("2:02");
  });

  it("never names the old dialer in the card copy or the captions", () => {
    expect(FIELD_GUIDE.description).not.toMatch(/ready ?mode|old dialer|break/i);
    const captions = readFileSync(publicFile(FIELD_GUIDE.captions), "utf8");
    expect(captions).not.toMatch(/ready ?mode|\bbreak\b|phone status|background dialing/i);
    expect(captions).toContain("I’m appointed through Ethos.");
    expect(captions).toContain("Post the deal when you have the written application.");
  });

  it("the orientation gate completes the film at its new length", () => {
    const sql = readFileSync("supabase/migrations/20261219160000_field_guide_without_old_dialer.sql", "utf8");
    expect(sql).toContain("('licensed',2,'field-guide',123)");
    const last = readFileSync(publicFile(FIELD_GUIDE.captions), "utf8").trim().split("\n").filter((l) => l.includes("-->")).pop() ?? "";
    const end = Number(last.split("-->")[1].trim().split(":").reduce((t, part) => t * 60 + Number(part), 0));
    expect(end).toBeLessThanOrEqual(123);
  });
});
