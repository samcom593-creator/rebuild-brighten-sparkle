import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";

const DIR = "supabase/migrations/";
const PATCH = "20270102053000_unlicensed_hire_emails_not_starved.sql";
const FN = /create or replace function public\.fn_course_lane_hired_unlicensed_sweep\(/i;
const ANY_EMAIL = "fn_course_lane_recent_touch(r.email_lower, null, r.agent_id, interval '20 hours', true)";

describe("licensing emails to unlicensed hires", () => {
  const sql = readFileSync(DIR + PATCH, "utf8");

  it("wait only for recruiting email, so the daily team email cannot hold them back", () => {
    expect(sql).toMatch(FN);
    expect(sql).toContain("r.agent_id, interval '20 hours', false)");
    expect(sql).not.toContain(ANY_EMAIL);
  });

  it("keep the rules that stop them", () => {
    expect(sql).toContain("fn_course_lane_block_reason(null, r.agent_id)");
    expect(sql).toContain("fn_course_lane_agent_course_started(r.agent_id)");
    expect(sql).toContain("is distinct from 'licensed'");
  });

  it("no later migration counts every email again", () => {
    const undone = readdirSync(DIR)
      .filter(f => f.endsWith(".sql") && f > PATCH)
      .filter(f => { const s = readFileSync(DIR + f, "utf8"); return FN.test(s) && s.includes(ANY_EMAIL); });
    expect(undone).toEqual([]);
  });
});
