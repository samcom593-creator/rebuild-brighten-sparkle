// Every live call is 10 minutes (Sam, 2026-12-01). Calendly holds duration 10 on all ten active
// event types, so the site and the emails must say 10 wherever they state a call length.
//
// These are exact-sentence pins on the files that said 15 or 30 before that day. The stale-phrase
// patterns only match a number placed next to the call it describes, so a timer, a cron interval
// or "starting in 15 min" elsewhere in the same file does not trip them.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

const PINS: Array<{ file: string; says: string[] }> = [
  { file: "src/pages/ScheduleCall.tsx", says: ["10-minute interview with Sam James."] },
  { file: "src/pages/AgentFlow.tsx", says: ['desc: "10-min screening call"'] },
  { file: "src/pages/ClientService.tsx", says: ["Book my 10-minute policy review"] },
  { file: "src/components/dashboard/AgentOnboardingStepper.tsx", says: ["Book the 10-minute fast-track call so contracting, training, and launch ownership are clear."] },
  { file: "src/components/dashboard/FirstLoginGuide.tsx", says: ["10 minutes with the team: contracting, your systems and your first-week plan."] },
  { file: "src/components/dashboard/QuickEmailMenu.tsx", says: ["or book a 10-min call:", "subject: `10 minutes, ${firstName}?`", "Let's do 10 minutes this week. I'll walk you through"] },
  { file: "supabase/functions/nudge-unworked-applications/index.ts", says: ["Book 10 min: ${CALENDLY_LICENSED}", "Book the 10-min call</a>"] },
  { file: "supabase/functions/send-outreach-email/index.ts", says: ["Would you be open to a quick 10-minute call</strong>", "In our 10-minute call, I can walk you through:"] },
  { file: "supabase/functions/seminar-confirmation/index.ts", says: ["so the next step is a quick 10-minute interview call.</p>", "The next step is a quick 10-minute interview call. Book a time:"] },
  { file: "supabase/functions/submit-application/welcome.ts", says: ["Pick a time for a 10-minute call with me, and have your NPN ready."] },
  { file: "supabase/functions/send-calendly-invite/index.ts", says: ["I want to spend 10 minutes with you on a call. No pitch, no pressure, just a straight conversation"] },
  { file: "supabase/functions/send-licensing-instructions/index.ts", says: ["Book your 10-minute onboarding call to lock in your first-week plan."] },
  { file: "supabase/functions/send-agent-onboarding-email/index.ts", says: ["Next step is your 10-minute onboarding call.", "Next step is your <strong>10-minute onboarding call</strong>."] },
  { file: "supabase/functions/send-agent-onboarding-email/reminders.ts", says: ["It takes 10 minutes."] },
  { file: "supabase/functions/welcome-new-agent/index.ts", says: ["Book the 10-minute onboarding call so your first-week plan and carrier setup are clear."] },
];

// A stated length other than 10 sitting right beside the call it describes.
const STALE = [
  /\b(?:15|20|30|45)[- ]?min(?:ute)?s?,? (?:call|interview|screening|policy review|onboarding|fast-track|with (?:the team|you|me|Sam))/i,
  /\b10 to 15 minute/i,
  /\b(?:book|do|spend|takes|grab) (?:15|20|30|45) min/i,
  /`(?:15|20|30|45) minutes, \$\{firstName\}/,
];

describe("stated call length is 10 minutes", () => {
  for (const { file, says } of PINS) {
    it(`${file} says 10 minutes and nothing longer`, () => {
      const text = source(file);
      for (const sentence of says) expect(text).toContain(sentence);
      for (const pattern of STALE) expect(text).not.toMatch(pattern);
    });
  }

  it("the stale-phrase patterns can fail: each one catches the sentence it replaced", () => {
    const before = [
      "15-minute interview with Sam James.",
      "15-min screening call",
      "Book my 15-minute policy review",
      "Book the 30-minute fast-track call so contracting, training, and launch ownership are clear.",
      "30 minutes with the team: contracting, your systems and your first-week plan.",
      "or book a 15-min call:",
      "subject: `15 minutes, ${firstName}?`",
      "Let's do 15 minutes this week.",
      "Book 15 min: ${CALENDLY_LICENSED}",
      "Would you be open to a quick 15-minute call",
      "so the next step is a quick 10 to 15 minute interview call.",
      "Pick a time for a 15-minute call with me, and have your NPN ready.",
      "I want to spend 15 minutes with you on a call",
      "Book your 30-minute onboarding call to lock in your first-week plan.",
      "It takes 30 minutes.",
    ];
    for (const sentence of before) {
      expect(STALE.some((pattern) => pattern.test(sentence)), sentence).toBe(true);
    }
  });
});
