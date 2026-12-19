import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Onboarding comms copy (lane onboarding-comms, 2026-12-19). Source pins in the house pattern: each asserts the
 * banned wording is gone from the place a new hire or a leader reads it, so it cannot drift back.
 */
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
    expect(body).not.toContain("—");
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
