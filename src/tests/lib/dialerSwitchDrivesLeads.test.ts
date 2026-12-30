import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const sql = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261230104500_dialer_switch_drives_leads.sql"), "utf8");
const body = sql.slice(sql.indexOf("CREATE OR REPLACE FUNCTION public.galaxy_owner_dialer_seat"));
const [on, off] = body.split(/\n {2}else\n/);

describe("the dialer switch drives the leads switch (Sam 2026-12-28)", () => {
  it("checks the owner before anything moves", () => {
    expect(on.indexOf("raise exception 'owner only'")).toBeGreaterThan(0);
    expect(on.indexOf("raise exception 'owner only'")).toBeLessThan(on.indexOf("update public.dialer_agent_logins"));
  });
  it("on brings leads back through the Lead Manager function, only when the seat really opened", () => {
    expect(on).toMatch(/lead_view_paused\(p_user_id\)\s+and exists \([^;]*l\.owner_switch and l\.active\) then\s+perform public\.lead_view_pause_set\(p_user_id, false\)/);
  });
  it("off hides leads the same way, and never the owner's own", () => {
    expect(off).toMatch(/p_user_id is distinct from auth\.uid\(\) and not galaxy_operations\.lead_view_paused\(p_user_id\)[^;]*perform public\.lead_view_pause_set\(p_user_id, true\)/);
  });
});
