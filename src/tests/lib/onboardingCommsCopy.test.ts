import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Onboarding comms copy (lane onboarding-comms, 2026-12-19). Source pins in the house pattern: each asserts the
 * banned wording is gone from the place a new hire or a leader reads it, so it cannot drift back.
 */
const EM_DASH = String.fromCharCode(0x2014);
const read = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

/** The body of one top-level function, from its declaration to the next top-level declaration or comment block. */
function functionBody(src: string, name: string): string {
  const start = src.indexOf(`function ${name}(`);
  expect(start, `${name} not found`).toBeGreaterThanOrEqual(0);
  const rest = src.slice(start);
  const end = rest.search(/\n\}\n/);
  expect(end).toBeGreaterThan(0);
  return rest.slice(0, end + 2);
}

describe("unlicensed hire welcome email (send-agent-onboarding-email buildGetLicensedEmail)", () => {
  const body = functionBody(read("supabase/functions/send-agent-onboarding-email/index.ts"), "buildGetLicensedEmail");

  it("promises written help only: no call, no booking link before the state exam (directive 6)", () => {
    expect(body).not.toMatch(/get you on a call|Book a call|bookingUrl\s*\?/i);
    expect(body).toContain("a manager answers you in writing");
    // The ignored parameter is the only trace of the old booking link, and it is never read.
    expect(body.match(/_bookingUrl/g)).toHaveLength(1);
  });

  it("spells license the US way in the subject and body", () => {
    expect(body).not.toMatch(/licence/i);
    expect(body).toContain('const subject = "Step 1: get your insurance license"');
  });

  it("does not tell a day-one hire that every step is posted to the team", () => {
    expect(body).not.toMatch(/posted to the team|whole floor/i);
  });

  it("points at the public licensing guide on the Galaxy domain and carries no em-dash", () => {
    expect(body).toContain('const licenseUrl = "https://galaxyfinancial.org/get-licensed"');
    expect(body).not.toMatch(/apex-financial\.org/);
    expect(body).not.toContain(EM_DASH);
  });
});

describe("Hire Launch Board send confirmation", () => {
  const board = read("src/components/hires/HireLaunchBoard.tsx");

  it("names what the trigger really sends: the course, the Slack invite and the onboarding video", () => {
    expect(board).toContain("will be sent the course, the Slack invite and the onboarding video");
    expect(board).not.toMatch(/course and Discord invites/);
    expect(board).not.toMatch(/Book your call with Sam/);
  });
});

describe("recruiting 'Pick a time with Sam' email never reaches a hire (migration 20261219240100)", () => {
  const sql = read("supabase/migrations/20261219240100_recruit_call_not_for_hires.sql");

  it("the agents trigger branch never offers the recruiting call", () => {
    expect(sql).toContain("perform public.fn_recruit_license_handoff(null, new.id, false);");
    expect(sql).not.toContain("perform public.fn_recruit_license_handoff(null, new.id, true);");
    // The applicant side keeps its behaviour: an UPDATE of license_status may still offer the call.
    expect(sql).toContain("perform public.fn_recruit_license_handoff(new.id, null, tg_op = 'UPDATE');");
  });

  it("the call email needs that no active hire holds the application, and the hire-only contracting email drops the link", () => {
    expect(sql).toMatch(/elsif p_offer_call and not v_booked and app\.id is not null and hire\.id is null/);
    expect(sql).not.toMatch(/Pick a time with Sam: ' \|\| v_call/);
    expect(sql).not.toMatch(/'<p><a href="' \|\| v_call \|\| '">Pick a time with Sam<\/a><\/p>'/);
  });

  it("sends and enqueues nothing itself: only function definitions", () => {
    const statements = sql.replace(/--[^\n]*\n/g, "").replace(/\$function\$[\s\S]*?\$function\$/g, "").trim();
    expect(statements).not.toMatch(/\b(insert|update|delete|perform|select)\b/i);
  });
});

describe("Next Step 'hired' first week: distinct day-2 and day-4 copy, no repeated welcome (migration 20261219240200)", () => {
  const sql = read("supabase/migrations/20261219240200_hired_first_week_step_copy.sql");

  it("drops the hour-6 repeat of the day-1 welcome and keeps day 2 and day 4", () => {
    expect(sql).toMatch(/set reminder_cadence = 'hour:24,72'[\s\S]*where stage_key = 'hired'\s+and reminder_cadence = 'hour:6,24,72'/);
    expect(sql).toMatch(/'hired', 'hour24'/);
    expect(sql).toMatch(/'hired', 'hour72'/);
    expect(sql).not.toMatch(/'hired', 'hour6'/);
  });

  it("names the huddle exactly as the calendar series has it and invites the weekend session", () => {
    expect(sql).toContain("Join the team huddle every weekday at 10:00 AM Central, in Slack, camera on.");
    expect(sql).toContain("Be on the Monday team huddle at 10:00 AM Central, in Slack, camera on.");
    expect(sql).toContain("this weekend''s training session");
  });

  it("links only galaxyfinancial.org, with no dead STOP mailto, no retired call and no em-dash", () => {
    // Graded on the statements, not the header comment that explains what was wrong.
    const code = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");
    expect(code).not.toMatch(/apex-financial\.org|reply STOP|mailto:/i);
    expect(code).not.toMatch(/Book your call|onboarding-call|calendly/i);
    expect(code).toContain("https://galaxyfinancial.org/dashboard/training/sales-course");
    expect(sql).not.toContain(EM_DASH);
    expect(code).not.toMatch(/\b(delete|perform)\b/i);
  });
});

describe("Next Step copy on the Galaxy host, written help before the exam (migration 20261219240300)", () => {
  const sql = read("supabase/migrations/20261219240300_next_step_galaxy_links.sql");
  const code = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");

  it("rewrites the retired host in every text column of both tables", () => {
    for (const col of ["next_action_url", "sms_template", "telegram_template", "candidate_message_template", "email_subject_template", "email_body_template", "manager_alert_template"]) {
      const rewrite = new RegExp(`${col}\\s+= regexp_replace\\(${col}, 'https\\?://\\(www\\\\\\.\\)\\?apex-financial\\\\\\.org', 'https://galaxyfinancial\\.org', 'gi'\\)`);
      expect(code, col).toMatch(rewrite);
    }
    expect(code.match(/'https:\/\/galaxyfinancial\.org', 'gi'\)/g)?.length).toBeGreaterThanOrEqual(9);
  });

  it("strips the dead reply-STOP mailto with the dispatcher's own pattern", () => {
    const footer = read("supabase/functions/next-step-dispatch/footer.ts");
    expect(footer).toContain('mailto:[^"]*@(?:apex-financial|galaxyfinancial)\\.org[^"]*"[^>]*>\\s*reply\\s+STOP\\s*<\\/a>');
    expect(code).toContain('mailto:[^"]*@(apex-financial|galaxyfinancial)\\.org[^"]*"[^>]*>\\s*reply\\s+STOP\\s*</a>');
  });

  it("offers applicants written help, never a call, before the exam (directive 6)", () => {
    expect(code).toContain("Questions? Ask on your status page: https://galaxyfinancial.org/status/{{application_id}}#ask");
    expect(code).toMatch(/where stage_key = 'applied' and step_key = 'hour72'/);
    expect(code).toMatch(/where stage_key = 'applied' and step_key = 'rearm'/);
    const written = code.split("set email_body = '").slice(1).map((s) => s.split("|| substring")[0]).join(" ");
    expect(written).toContain("recruiting answers you in writing");
    expect(written).not.toMatch(/Book|call: |calendly|licensing-questions/i);
  });

  it("updates text only: nothing deleted, sent or enqueued", () => {
    expect(code).not.toMatch(/\b(delete|insert|perform|net\.http)\b/i);
  });

  it("the ManyChat YouTube reply sends the Galaxy apply link with Sam's code", () => {
    const hook = read("supabase/functions/manychat-webhook/index.ts");
    expect(hook).not.toMatch(/apex-financial\.org/);
    expect(hook).toContain("const YOUTUBE_ASK_REPLY = `apply here and i\\u2019ll get you going 📩 ${APPLY_URL}?ref=SJAMES01`;");
    expect(hook).toContain('const APPLY_URL = "https://galaxyfinancial.org/apply";');
  });
});

describe("retired onboarding-call plumbing (migration 20261219240400)", () => {
  const sql = read("supabase/migrations/20261219240400_retire_onboarding_call_invite_cron.sql");
  const code = sql.split("\n").filter((line) => !line.trimStart().startsWith("--")).join("\n");

  it("unschedules only the empty invite drain, guarded on the job existing", () => {
    expect(code).toMatch(/if exists \(select 1 from cron\.job where jobname = 'apex-onboarding-call-invites-5min'\) then\s+perform cron\.unschedule\('apex-onboarding-call-invites-5min'\);/);
    expect(code.match(/cron\.unschedule/g)).toHaveLength(1);
    // The gap sweep queues the onboarding VIDEO email (legacy kind name 'onboarding_call'); it stays.
    expect(code).not.toMatch(/apex-onboarding-call-gap-sweep|fn_enqueue_onboarding_call_booking|fn_enqueue_hired_licensed_onboarding/);
  });

  it("closes the parked hired_whatsapp rows the way the sender does, never claiming a send or deleting", () => {
    expect(code).toContain("last_error = 'retired_channel: use Slack onboarding'");
    expect(code).toMatch(/where email_kind = 'hired_whatsapp'\s+and sent_at is null\s+and attempt_count < 5/);
    expect(code).not.toMatch(/sent_at\s*=|\bdelete\b|\binsert\b|net\.http/i);
    const sender = read("supabase/functions/send-agent-onboarding-email/index.ts");
    expect(sender).toContain('last_error: "retired_channel: use Slack onboarding"');
  });

  it("the onboarding_call kind still sends the onboarding video, which is why its enqueue stays", () => {
    const sender = read("supabase/functions/send-agent-onboarding-email/index.ts");
    expect(sender).toMatch(/row\.email_kind === "onboarding_call"\) \{\s+built = buildOnboardingVideoEmail/);
  });
});
