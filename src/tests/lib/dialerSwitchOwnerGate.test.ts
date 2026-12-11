import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The owner works from two logins. On 2026-12-08 the dialer switch board (Lead Manager > Dialer and lead
// switches) accepted only one of them, so his own page answered "Owner only." all day and no switch could be
// flipped from the site. This pins the shipped gate: both owner logins, each with the admin role and a live
// session, and nobody else.
const MIG = resolve(__dirname, "../../../supabase/migrations/20261208223500_dialer_switch_owner_logins.sql");

describe("dialer switch owner gate", () => {
  const sql = readFileSync(MIG, "utf8");
  // the body of galaxy_operations.can_switch_dialers(): the text between its two $$ marks
  const helper = sql.slice(sql.indexOf("as $$") + 5, sql.indexOf("$$;"));

  it("admits both owner logins, each only with the admin role and a live session", () => {
    expect(helper).toContain("'71826bba-5577-4810-a226-1f6f2ad5288a'::uuid");
    expect(helper).toContain("'811fc5f4-05f4-446e-a916-445ce7fd051f'::uuid");
    expect(helper).toMatch(/\)\s*,\s*false\)\s+and\s+public\.is_owner\(\)\s+and\s+exists\s*\(/);
    expect(helper).toMatch(/from auth\.sessions s\s+where s\.user_id = auth\.uid\(\) and s\.id::text = auth\.jwt\(\)->>'session_id'/);
  });

  it("names no third login and never falls back to a role on its own", () => {
    expect(helper.match(/'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'/g)).toHaveLength(2);
    expect(helper).not.toMatch(/\bor\b/);
    expect(helper).not.toMatch(/has_role|can_view_sold_calls|manager/);
  });

  it("keeps the helper off the API and moves both switch functions onto it", () => {
    expect(sql).toContain("revoke all on function galaxy_operations.can_switch_dialers() from public, anon, authenticated;");
    expect(sql).toContain("'public.dialer_access_board()'::regprocedure");
    expect(sql).toContain("'public.dialer_access_set(integer, boolean)'::regprocedure");
    expect(sql).toContain("replace(d, 'if not public.is_sam() then', 'if not galaxy_operations.can_switch_dialers() then')");
    expect(sql).toMatch(/raise exception 'owner gate not found in %'/);
  });
});
