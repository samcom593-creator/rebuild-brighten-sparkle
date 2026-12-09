import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// 2026-12-09: the switch page said a dialer login was On while its password no longer signed in, and the page had
// nothing to press. The page now shows the last real sign-in test and can ask for one. This pins the database side:
// all three functions stay owner-gated and off the anonymous API, and a switch wipes the last test result.
const sql = readFileSync(resolve(__dirname, "../../../supabase/migrations/20261209155917_dialer_signin_health.sql"), "utf8");

describe("dialer sign-in health", () => {
  it("keeps the board, the switch and the test request behind the owner gate", () => {
    expect(sql.match(/if not galaxy_operations\.can_switch_dialers\(\) then raise exception 'Owner only\.'/g)).toHaveLength(3);
    for (const fn of ["dialer_access_board()", "dialer_access_set(integer, boolean)", "dialer_access_check(integer)"]) {
      expect(sql).toContain(`revoke all on function public.${fn} from public, anon;`);
      expect(sql).toContain(`grant execute on function public.${fn} to authenticated, service_role;`);
    }
  });

  it("wipes the last test when a login is switched, so On never shows a stale Signs in", () => {
    expect(sql).toMatch(/off_with_leads = false, signin_ok = null, signin_checked_at = null, signin_detail = null, check_requested_at = null/);
  });

  it("never sends a password to the board", () => {
    expect(sql).not.toMatch(/decrypted_secret/);
    expect(sql).toContain("(pl.secret_id is not null) as has_password");
  });
});
