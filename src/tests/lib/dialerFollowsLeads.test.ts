import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");
const dialer = source("supabase/migrations/20261209020000_dialer_follows_leads.sql");
const shared = source("supabase/migrations/20261209020100_shared_login_check.sql");

describe("dialer follows leads", () => {
  it("switches linked dialer logins off when leads go off and back on only what it switched off", () => {
    expect(dialer).toMatch(/after insert or delete on galaxy_operations\.lead_view_pauses/);
    expect(dialer).toMatch(/set allowed = false, off_with_leads = true/);
    expect(dialer).toMatch(/set allowed = true, off_with_leads = false[\s\S]*where not d\.is_system and d\.off_with_leads/);
  });

  it("lets a hand flip on the dialer switch win over the leads rule", () => {
    expect(dialer).toMatch(/create or replace function public\.dialer_access_set[\s\S]*off_with_leads = false/);
    expect(dialer).toMatch(/can_switch_dialers\(\)/);
  });

  it("keeps the helper and the shared-login check away from browsers", () => {
    expect(dialer).toMatch(/revoke execute on function galaxy_operations\.dialer_follow_leads_apply\(uuid, boolean, uuid\) from public, anon, authenticated/);
    expect(shared).toMatch(/revoke execute on function galaxy_operations\.shared_login_suspects\(integer\) from public, anon, authenticated/);
  });

  it("flags two or more states and ignores sign-ins whose state is unknown", () => {
    expect(shared).toMatch(/having count\(distinct e\.k\) >= 2/);
    expect(shared.match(/not like 'net:%'/g)?.length).toBe(2);
  });
});
