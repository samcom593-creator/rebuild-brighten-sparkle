import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Onboarding-6 (2026-12-19): the launch roadmap promised "dialer training" and objection, dialer and underwriting
 * modules that the six-lesson course does not have, and showed "0 of N" before a first pass. The roadmap now
 * describes the lessons that exist, counts a pass on a retired ReadyMode lesson for the lesson that replaced it,
 * and the dialer step has no button because there is nothing for the agent to do until the seat is on.
 */
const sql = readFileSync("supabase/migrations/20261219160200_onboarding_roadmap_course_copy.sql", "utf8");
const body = sql.split("\n").filter((line) => !line.trim().startsWith("--")).join("\n");
const stepper = readFileSync("src/components/dashboard/AgentOnboardingStepper.tsx", "utf8");

describe("launch roadmap matches the six-lesson course", () => {
  it("names no retired tool and promises no lesson that does not exist", () => {
    for (const text of [body, stepper]) {
      expect(text).not.toMatch(/ready ?mode|agentlink|quoter/i);
      expect(text).not.toMatch(/dialer training|objections, dialer|underwriting modules|underwriting walkthroughs|four system walkthroughs/i);
    }
    expect(body).toContain("Six short lessons: the closer routine, the script, your first shift, the pipeline and quoting in Ethos.");
    expect(stepper).toContain("Six short lessons: the ${BRAND.shortName} closer routine, the script, your first shift, the pipeline and quoting in Ethos.");
  });

  it("shows a lesson count only once one is passed, and opens the course itself", () => {
    expect(body).toContain("when v_passed_modules > 0 then v_passed_modules || ' of ' || v_active_modules || ' lessons passed.");
    expect(body).not.toContain("when v_started_modules > 0 then v_passed_modules");
    expect(body).toContain("'/dashboard/training/sales-course'");
    expect(body).not.toContain("/dashboard/recruiting/training/library");
  });

  it("counts a retired ReadyMode lesson pass for the lesson that replaced it", () => {
    expect(body).toContain("when 'a8e10000-0000-4000-8000-000000000001'::uuid then 'a8e10000-0000-4000-8000-000000000005'::uuid");
    expect(body).toContain("when 'a8e10000-0000-4000-8000-000000000002'::uuid then 'a8e10000-0000-4000-8000-000000000006'::uuid");
    expect(body).toContain("count(distinct x.slot) filter (where x.passed)");
  });

  it("the dialer step waits on the seat with no dead button", () => {
    expect(body).toContain("'Your Galaxy Dialer seat is being set up. Your manager switches it on, and this step completes when it is.'");
    expect(body).toMatch(/'key', 'dialer'[\s\S]*?'action_label', null,\s*'action_url', null/);
    expect(body).toContain("v_dialer := coalesce(v_agent.has_dialer_login, false);");
  });
});
