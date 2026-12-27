import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { HELP_NEEDS, helpRequestHref, helpRequestPrefill } from "@/lib/helpRequest";

// MP-316: "ask your manager" with nothing to tap is replaced by a link into the existing Support Desk.

describe("help request links", () => {
  it("open the existing Support Desk with the need named", () => {
    expect(helpRequestHref("leads-access")).toBe("/dashboard/help?tab=desk&need=leads-access");
    expect(helpRequestHref("course-login")).toBe("/dashboard/help?tab=desk&need=course-login");
  });

  it("start the form with a fixed area and subject, never free text from the address bar", () => {
    expect(helpRequestPrefill("quiz-reset")).toEqual({ category: "licensing_training", subject: "Please reset my quiz so I can retake it" });
    expect(helpRequestPrefill("leads-paused")).toEqual({ category: "account_access", subject: "My leads are paused" });
    for (const need of [null, undefined, "", "toString", "__proto__", "Free text <b>here</b>"]) {
      expect(helpRequestPrefill(need)).toBeNull();
    }
  });

  it("use only areas Support Desk already offers", () => {
    const desk = readFileSync("src/components/support/SupportDesk.tsx", "utf8");
    for (const { category } of Object.values(HELP_NEEDS)) expect(desk).toContain(`["${category}",`);
  });

  it("never mention income or the retired dialer", () => {
    for (const { subject } of Object.values(HELP_NEEDS)) {
      expect(subject).not.toMatch(/ready ?mode|commission|income|\$|—/i);
    }
  });
});

/** Source text with comments blanked, so a comment that quotes the old wording is not read as screen copy. */
const code = (file: string) =>
  readFileSync(file, "utf8").replace(/\/\*[\s\S]*?\*\//g, " ").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

/**
 * Each screen below used to tell an agent to ask, text or message their manager (or upline, or Sam) and gave
 * them nothing to tap. Each now carries a help request link or names the button already on the page.
 */
const REPLACED_DEAD_ENDS: Array<{ file: string; gone: string; now: string }> = [
  { file: "src/components/leads/LeadAccessGate.tsx", gone: "Ask your manager to review your workspace access", now: 'helpRequestHref("leads-access")' },
  { file: "src/components/leads/LeadAccessGate.tsx", gone: "in the Discord room and message Sam. Your", now: 'helpRequestHref("leads-paused")' },
  { file: "src/pages/GetLicensed.tsx", gone: "Text your manager anytime.", now: 'need: "licensing"' },
  { file: "src/pages/GetLicensed.tsx", gone: "text or email your manager and we will resend it", now: 'helpHref("course-login")' },
  { file: "src/pages/GalaxyDialer.tsx", gone: "Ask your manager to switch it on", now: "Tap Request dialer access below. Sam switches seats on" },
  { file: "src/pages/GalaxyDialer.tsx", gone: "Ask your manager to add one", now: "Tap Request dialer access below and Sam adds one" },
  { file: "src/components/dialer/GalaxyDialPad.tsx", gone: "Ask your upline.", now: "Reload this page and tap Request dialer access." },
  { file: "src/pages/HelpCenter.tsx", gone: "ask your manager to switch it on", now: "tap Request dialer access on that page" },
  { file: "src/pages/HelpCenter.tsx", gone: "on this page or message your manager", now: "Open Support Desk" },
  { file: "src/pages/HelpCenter.tsx", gone: "When in doubt: ask your manager.", now: "Ask before I post" },
  { file: "src/components/course/CourseQuiz.tsx", gone: "Ask your manager to reset this module", now: 'helpRequestHref("quiz-reset")' },
  { file: "src/components/training/TrainingPathPanel.tsx", gone: "Ask your manager to resolve the account", now: 'helpRequestHref("training-account")' },
  { file: "src/pages/CourseCatalog.tsx", gone: "Ask your manager to resolve your training account", now: 'helpRequestHref("training-account")' },
  { file: "src/lib/trainingIdentity.ts", gone: "ask your manager to review access", now: "send a help request if it keeps happening" },
  { file: "src/lib/trainingIdentity.ts", gone: "Ask your manager to review that history", now: "Send a help request and the team will join it" },
];

describe("dead ends replaced with a working next step", () => {
  it.each(REPLACED_DEAD_ENDS)("$file: \"$gone\" is gone", ({ file, gone, now }) => {
    const source = code(file);
    expect(source).not.toContain(gone);
    expect(source).toContain(now);
  });

  it("no replaced screen still sends an agent to their manager or upline with nothing to tap", () => {
    for (const file of new Set(REPLACED_DEAD_ENDS.map((d) => d.file))) {
      expect(code(file)).not.toMatch(/\b(ask|text|message|email|contact|tell) (or email )?your (manager|upline)\b/i);
    }
  });
});

describe("agent login tells a first-timer the true way in", () => {
  const login = code("src/pages/AgentNumbersLogin.tsx");
  const addAgent = readFileSync("supabase/functions/add-agent/index.ts", "utf8");

  it("no longer offers a default password that new accounts do not have", () => {
    expect(addAgent).toContain("Strong random password");
    expect(login).not.toMatch(/Try 123456/);
    expect(login).not.toMatch(/default password/i);
    expect(login.match(/123456/g) ?? []).toHaveLength(1); // the legacy forced-change check only, never shown
  });

  it("points at the reset email that lets them set their own password", () => {
    expect(login).toContain("Tap 'Forgot password?' and we will email you a link to set one.");
    expect(login).toContain("Email me a link to set one");
    expect(login).toContain('supabase.functions.invoke("send-password-reset"');
  });
});

describe("the licensing guide sends each reader to a desk they can open", () => {
  it("an applicant asks on their status page; a team member opens a Support Desk request", () => {
    const page = code("src/pages/GetLicensed.tsx");
    expect(page).toContain("applicationId ? `/status/${encodeURIComponent(applicationId)}#ask` : helpRequestHref(need)");
    expect(page).not.toMatch(/to=\{helpRequestHref\(/);
  });
});
