/**
 * Week-one huddle reminders (supabase/migrations/20261219210200_agent_rhythm_week_one_reminders.sql).
 *
 * Pinned (Sam 2026-12-18): Sunday evening and Monday 9:00 AM Central to every agent hired in the last
 * 7 days, in-app plus the receipted email pipeline, deduped per agent per day, starting at the next
 * natural slot (nothing at deploy), never SMS, never a delete, and the Settings morning toggle opts out.
 * Exercised end to end on a local Postgres 17 with stubs on 2026-12-19 (slot, off-slot, rerun dedupe,
 * opt-out, suspended, hired 18 days ago, CDT Sunday).
 */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const sql = readFileSync(resolve(__dirname, "../../../supabase/migrations/20261219210200_agent_rhythm_week_one_reminders.sql"), "utf8");
const code = sql.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

describe("week-one rhythm reminders", () => {
  it("acts only in the Sunday 18:00 and Monday 09:00 Central hours", () => {
    expect(code).toContain("p_now at time zone 'America/Chicago'");
    expect(code).toContain("when v_dow = 0 and v_hour = 18 then 'sunday_evening'");
    expect(code).toContain("when v_dow = 1 and v_hour = 9 then 'monday_morning'");
    expect(code).toContain("'not a reminder slot'");
  });

  it("reaches only active workspace agents hired in the last 7 days who have not opted out", () => {
    expect(code).toContain("h.hire_day > v_day - 7 and h.hire_day <= v_day");
    expect(code).toContain("galaxy_operations.workspace_membership(a.user_id) is not null");
    expect(code).toContain("public.fn_user_is_suspended(a.user_id) is not true");
    expect(code).toContain("coalesce(np.morning_huddle, true)");
  });

  it("is deduped per agent per day and uses in-app plus the receipted email pipeline", () => {
    expect(code).toContain("primary key (agent_id, day)");
    expect(code).toContain("on conflict (agent_id, day) do nothing");
    expect(code).toContain("public.fn_emit_inbox_notification(");
    expect(code).toContain("public.fn_hire_lane_email_enqueue('rhythm_week_one'");
    expect(code).not.toMatch(/sms|send-sms|outbox_events/i);
  });

  it("sends nothing at deploy time and deletes nothing", () => {
    expect(code).not.toMatch(/\bdelete\s+from\b/i);
    expect(code).not.toMatch(/\btruncate\b/i);
    // The tick only runs from cron; the migration never calls it.
    expect(code).not.toMatch(/^\s*select galaxy_operations\.week_one_rhythm_tick/m);
    expect(code).toContain("$$select galaxy_operations.week_one_rhythm_tick(false)$$");
  });

  it("keeps every existing hire-lane email kind when it adds its own", () => {
    for (const kind of ["starter_pack", "contracting_request", "recruit_page", "recruit_digest", "morning_leads",
      "license_state_ask", "recruit_license_owner", "recruit_license_call", "recruit_license_contracting", "rhythm_week_one"]) {
      expect(code).toContain(`'${kind}'`);
    }
  });

  it("uses the weekday huddle copy and no em-dashes", () => {
    expect(code).toContain("It runs every weekday.");
    expect(code).not.toContain("—");
  });
});
