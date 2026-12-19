import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

// builders-3: a leader may edit only their own downline, and nobody but the owner
// changes pay, carrier login or leader flags with a direct write.
describe("agents update scope and pay-column guard", () => {
  const migration = source("supabase/migrations/20261219220100_agents_update_team_scope.sql");
  const quickEdit = source("src/components/dashboard/AgentQuickEditDialog.tsx");

  it("scopes the restrictive update policy's manager branch to the downline", () => {
    const block = migration.slice(migration.indexOf("alter policy agents_update_scoped"));
    const policy = block.slice(0, block.indexOf(";"));
    expect(policy).toContain("using (");
    expect(policy).toContain("with check (");
    // Every manager branch is paired with the downline walk.
    const managerBranches = policy.match(/'manager'::public\.app_role\)[^\n]*/g) ?? [];
    expect(managerBranches.length).toBe(2);
    for (const branch of managerBranches) expect(branch).toContain("apex_can_read_agent(id)");
  });

  it("widens the onboarding-stage policy from invited_by only to the full downline", () => {
    const block = migration.slice(migration.indexOf('alter policy "Managers can update team agent onboarding stage"'));
    const policy = block.slice(0, block.indexOf(";"));
    expect(policy).toContain("apex_can_read_agent(id)");
    expect(policy).not.toContain("invited_by_manager_id");
  });

  it("guards pay, carrier token and leader flags against direct non-admin writes", () => {
    for (const col of [
      "comp_percentage", "contract_percentage", "override_rate", "comp_approval_status",
      "comp_approved_at", "comp_approved_by", "insuracloud_api_token", "leader_notes",
      "is_manager", "account_mode",
    ]) {
      expect(migration).toContain(`new.${col} is distinct from old.${col}`);
    }
    expect(migration).toContain("current_user <> 'authenticated'");
    expect(migration).toContain("public.apex_is_admin()");
    expect(migration).toMatch(/create trigger trg_guard_agent_pay_columns\s+before update of/);
    // Never a destructive or outbound statement in this migration.
    expect(migration).not.toMatch(/\bdelete\s+from\b/i);
    expect(migration).not.toMatch(/net\.http_post|enqueue/i);
  });

  it("quick edit only sends and shows comp fields to the owner", () => {
    expect(quickEdit).toMatch(/\.\.\.\(isAdmin \? \{\s+comp_percentage: normalizedComp/);
    expect(quickEdit).toContain('{isAdmin ? (\n              <div className="space-y-1.5">\n                <Label htmlFor="agent-edit-comp">');
    expect(quickEdit).toContain("if (isAdmin && (!Number.isFinite(normalizedComp)");
  });
});
