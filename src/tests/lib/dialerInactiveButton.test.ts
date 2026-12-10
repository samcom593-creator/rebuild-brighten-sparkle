import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// 2026-12-09: the owner asked for one tap on the dialer switch page that closes a person's dialer and leads for
// inactivity and tells Slack and Discord their seat is open. This pins the database side: owner only, off the
// anonymous API, built on the existing lead pause (so nothing is taken away and Back on restores it), and no
// existing switch function redefined.
const sql = readFileSync(resolve(__dirname, "../../../supabase/migrations/20261209183317_dialer_inactive_button.sql"), "utf8");

describe("dialer Inactive button", () => {
  it("keeps the press, the undo and the list behind the owner gate and off the anonymous API", () => {
    expect(sql.match(/if not galaxy_operations\.can_switch_dialers\(\) then raise exception 'Owner only\.'/g)).toHaveLength(3);
    for (const fn of ["dialer_access_inactive(integer)", "dialer_access_active(integer)", "dialer_inactive_board()"]) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon;`);
      expect(sql).toContain(`grant execute on function public.${fn} to authenticated, service_role;`);
    }
    expect(sql).toContain("alter table galaxy_operations.dialer_inactive_calls enable row level security;");
    expect(sql).toContain("revoke all on galaxy_operations.dialer_inactive_calls from public, anon, authenticated;");
  });

  it("hides leads through the existing pause, so nothing is taken away and Back on brings them back", () => {
    expect(sql).toContain("perform public.lead_view_pause_set(v_user, true);");
    expect(sql).toContain("perform public.lead_view_pause_set(c.user_id, false);");
    // leads come back only when this press hid them
    expect(sql).toMatch(/if c\.paused_leads and c\.user_id is not null and galaxy_operations\.lead_view_paused\(c\.user_id\) then/);
    // never the owner's own leads, never an admin login
    expect(sql).toContain("v_user is distinct from auth.uid()");
    expect(sql).toContain("if d.rm_group_id = '46' then raise exception");
  });

  it("answers a second press with the first one, so the team gets one message", () => {
    expect(sql).toMatch(/if not d\.allowed and d\.note = 'Off for inactivity' then[\s\S]*?'again', true/);
  });

  it("wipes the last sign-in test when the login is switched, like the hand switch does", () => {
    expect(sql.match(/signin_ok = null, signin_checked_at = null, signin_detail = null, check_requested_at = null/g)).toHaveLength(2);
  });

  it("does not redefine the board, the switch or the lead pause", () => {
    expect(sql).not.toMatch(/create or replace function public\.(dialer_access_board|dialer_access_set|dialer_access_check|lead_view_pause_set)\(/);
  });
});
