import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Until this migration every production insert stamped first_deal_at on ALL applicants assigned to the seller:
// 993 people "had a first deal", 3 really did, and the recruiting board counted them as contracted.
const sql = readFileSync("supabase/migrations/20261223195000_applicant_first_deal_own_sale_only.sql", "utf8");
const fn = sql.slice(sql.indexOf("create or replace function public.auto_set_first_deal"), sql.indexOf("$function$;"));

describe("applications.first_deal_at", () => {
  it("is stamped on the seller's own application, never on applicants assigned to the seller", () => {
    expect(fn).toContain("a.id = g.source_application_id");
    expect(fn).toContain("g.id = new.agent_id");
    expect(fn).not.toContain("assigned_agent_id");
  });
  it("saves the old values, privately, before clearing them", () => {
    const save = sql.indexOf("insert into public.backup_applications_first_deal_20261223");
    const clear = sql.indexOf("update public.applications a\n   set first_deal_at = (select min(g.first_deal_at)");
    expect(save).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(save);
    expect(sql).toContain("backup_applications_first_deal_20261223 enable row level security");
    expect(sql).toContain("backup_applications_first_deal_20261223 from public, anon, authenticated");
  });
  it("turns every trigger it switched off back on", () => {
    const off = [...sql.matchAll(/disable trigger (\w+);/g)].map((m) => m[1]);
    const on = [...sql.matchAll(/enable trigger (\w+);/g)].map((m) => m[1]);
    expect(off).toHaveLength(2);
    expect(on).toEqual(off);
    expect(sql).not.toContain("session_replication_role");
  });
});
