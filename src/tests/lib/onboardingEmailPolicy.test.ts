import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

describe("licensed and unlicensed onboarding email policy", () => {
  const licensing = read("supabase/functions/send-licensing-instructions/index.ts");
  const welcome = read("supabase/functions/welcome-new-agent/index.ts");
  const course = read("supabase/functions/send-course-enrollment-email/index.ts");
  const queueWorker = read("supabase/functions/send-agent-onboarding-email/index.ts");
  const inviteModal = read("src/components/dashboard/InviteTeamModal.tsx");
  const retirement = read("supabase/migrations/20260828060000_retire_whatsapp_onboarding.sql");

  it("gives both license cohorts an ordered roadmap with community, account, and training steps", () => {
    for (const expected of [
      "Join the Galaxy Slack",
      "Set Up Your Galaxy Account",
      "Set Up Your Course Account",
      "Open Your Galaxy Roadmap",
      "Finish Online Training",
      "Complete Your Contracting Profile",
    ]) {
      expect(licensing).toContain(expected);
    }
    // Owner directive 2026-10-05: Discord is out of the agent journey; Slack is the one team workspace.
    // Owner directive 2026-11-26 (MP-FIRST-STEPS): the Discord invite is BACK in the hired first-steps email
    // and on Getting Started, read from system_settings.discord_invite_url. Slack stays the primary hub.
    // The licensing and welcome emails below still carry no Discord; only the first-steps email does.
    expect(licensing).not.toMatch(/discord/i);
    expect(licensing).not.toMatch(/whatsapp/i);
    // Contracting is the five-field profile on a signed-in page, not a spreadsheet or a private desk.
    expect(licensing).not.toMatch(/spreadsheet|contracting desk|start-contracting/i);
    expect(licensing).toContain("NOT_CONTRACTED_YET");
    expect(read("supabase/functions/_shared/contracting-profile.ts")).toContain("Submitting your information does not mean carrier contracting is complete.");
  });

  it("routes invite-created agents through the correct licensed or unlicensed welcome branch", () => {
    // §8 (2026-10-06): Invite Team no longer creates the account itself (that
    // path inserted a duplicate agents row and set a fixed password). It mints a
    // personal invitation; acceptance runs consume-invite-token, which branches
    // licensed vs unlicensed and queues contracting.
    expect(inviteModal).toContain("InviteAgentForm");
    expect(inviteModal).not.toContain("create-new-agent-account");
    expect(inviteModal).not.toContain('from("agents")');
    expect(welcome).toContain("licenseStatus === \"licensed\"");
    expect(welcome).toContain("Create Your XCEL Course Account");
    expect(welcome).toContain("Complete Online Training");
    expect(welcome).toContain("Open My Account &amp; Roadmap");
    expect(welcome).not.toMatch(/discord/i);
    expect(welcome).not.toMatch(/whatsapp/i);
  });

  it("uses the Galaxy licensed curriculum instead of sending licensed agents to prelicensing", () => {
    // MP-FIRST-STEPS (2026-11-26): the course email is the first-steps email, every link in one place.
    expect(queueWorker).toContain("Your first steps at Galaxy: training, Slack, Discord and your onboarding video");
    expect(queueWorker).toContain("Step 1 — Watch the training videos");
    // Sam 2026-12-09: the onboarding video replaced the onboarding call. No booking link in this email.
    expect(queueWorker).toContain("Step 3 — Join the Discord");
    expect(queueWorker).toContain("Step 4 — Watch your onboarding video");
    expect(queueWorker).not.toContain("Book your onboarding call");
    // WP6: the 6 required modules live on the sales course, so the course email points there.
    expect(queueWorker).toContain("const trainingUrl = FIELD_COURSE_URL");
    expect(read("supabase/functions/send-agent-onboarding-email/reminders.ts")).toContain('FIELD_COURSE_URL = "https://galaxyfinancial.org/dashboard/training/sales-course"');
    expect(queueWorker).not.toContain("Your Galaxy prelicensing course access is ready");
    expect(course).toContain("Your next-step roadmap");
    expect(course).toContain("Join the Galaxy Slack");
    expect(queueWorker).toContain("Join the Galaxy Slack");
    // The Discord step reads its link from settings (the same key Getting Started shows); the URL is never
    // hardcoded, and a missing link is said out loud instead of pointing a button at nothing.
    expect(queueWorker).toContain("Join the Discord");
    expect(queueWorker).toContain("settings.discord_invite_url");
    // Codex #482 kept: no ReadyMode in the course order, and the huddle is in Slack.
    expect(queueWorker).not.toMatch(/objections, ReadyMode/);
    // Sam 2026-12-18: the huddle is weekdays (Google Calendar series), not Monday only.
    expect(queueWorker).toContain("Join the team huddle in Slack #general, weekdays at 10:00 AM Central. Camera on.");
    expect(queueWorker).not.toContain("Join the Monday huddle");
    expect(queueWorker).not.toMatch(/discord\.gg/);
    expect(course).not.toMatch(/whatsapp/i);
    expect(queueWorker.match(/Slack is your <strong>primary team hub<\/strong>/g)).toHaveLength(1);
  });

  it("removes the retired channel from every active unlicensed email surface", () => {
    for (const file of [
      "supabase/functions/send-unlicensed-process-update/index.ts",
      "supabase/functions/send-daily-checkin-prompt/index.ts",
      "supabase/functions/send-bulk-unlicensed-outreach/index.ts",
    ]) {
      const source = read(file);
      expect(source, file).not.toMatch(/whatsapp/i);
      expect(source, file).toMatch(/slack/i);
    }
    // MP-ONBOARD-ANCHOR-PKG1 (2026-11-12): the day-0 welcome carries ONE next step, so the
    // Slack line moved to the status page with everything else. Its code must still never
    // name a retired channel (comments keep history, so they are stripped first).
    const code = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    for (const file of [
      "supabase/functions/submit-application/index.ts",
      "supabase/functions/submit-application/welcome.ts",
    ]) {
      const source = code(read(file));
      expect(source, file).not.toMatch(/whatsapp/i);
      expect(source, file).not.toMatch(/discord/i);
    }
  });

  it("retires old queue rows honestly and prevents future trigger enqueues", () => {
    expect(retirement).toContain("sent_at is null");
    expect(retirement).toContain("attempt_count = 5");
    expect(retirement).toContain("status = 'skipped'");
    expect(retirement.match(/hired_whatsapp/g)).toHaveLength(1);
    expect(retirement).toContain("'applicant-onboarding-v2'");
    expect(retirement).toContain("(new.id, 'course', now())");
    expect(retirement).toContain("(new.id, 'discord', now())");
  });

  it("keeps the old blast endpoint as a fail-closed compatibility route", () => {
    const retiredEndpoint = read("supabase/functions/send-whatsapp-onboarding-blast/index.ts");
    expect(retiredEndpoint).toContain("status: 410");
    expect(retiredEndpoint).toContain("sends nothing");
    expect(retiredEndpoint).not.toContain("resend.emails.send");
    expect(retiredEndpoint).not.toContain("send-sms");
  });
});
