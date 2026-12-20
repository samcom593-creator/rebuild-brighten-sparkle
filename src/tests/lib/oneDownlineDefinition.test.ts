import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

// builders-4 / builders-5: the manager home, team targets and the leader digest count the
// same team My Team lists, walking the roster's edge coalesce(manager_id, invited_by_manager_id).
describe("one downline definition", () => {
  const migration = source("supabase/migrations/20261219220300_one_downline_definition.sql");
  const digest = source("supabase/functions/manager-daily-digest/index.ts");

  it("walks the roster edge with the same signature and result shape", () => {
    expect(migration).toContain("CREATE OR REPLACE FUNCTION public.get_downline_agent_ids(p_root_agent_id uuid)");
    expect(migration).toContain("RETURNS TABLE(agent_id uuid)");
    expect(migration).toContain("STABLE SECURITY DEFINER");
    expect(migration).toContain("coalesce(a.manager_id, a.invited_by_manager_id) = d.id");
    expect(migration).not.toMatch(/ON a\.invited_by_manager_id = d\.id/);
    // UNION (not UNION ALL) is what ends a cycle in the walk.
    expect(migration).toMatch(/\bUNION\n/);
    expect(migration).not.toMatch(/UNION ALL/i);
    expect(migration).toContain("WHERE a.is_deactivated = false");
  });

  it("never writes rows or sends anything", () => {
    const sql = migration.replace(/^--.*$/gm, "");
    expect(sql).not.toMatch(/\b(delete\s+from|insert\s+into|update\s+public\.|truncate)\b/i);
    expect(sql).not.toMatch(/net\.http_post|schema_migrations|enqueue/i);
  });

  it("digest reads the team through the shared downline, not invited_by alone", () => {
    expect(digest).toContain('.rpc("get_downline_agent_ids", { p_root_agent_id: manager.id })');
    expect(digest).not.toContain('.eq("invited_by_manager_id", manager.id)');
    expect(digest).toContain(".filter((id: string) => id && id !== manager.id)");
  });

  it("digest totals come from the roster's production source on Phoenix days", () => {
    expect(digest).toContain('.from("mat_production_unified")');
    expect(digest).not.toContain('.from("daily_production")');
    expect(digest).toContain('timeZone: "America/Phoenix"');
  });

  it("every live onboarding stage lands in a digest bucket", () => {
    expect(digest).toContain('const COURSE_STAGES = ["onboarding", "pre_licensed", "training_online"]');
    expect(digest).toContain('["live", "evaluated"].includes(a.onboarding_stage || "")');
  });
});
