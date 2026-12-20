import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const source = (file: string) => fs.readFileSync(path.resolve(__dirname, `../../../${file}`), "utf8");

// builders-1: a leader is someone with an active team under them, read from one SQL
// definition by both the team RPCs and the client.
describe("team leader comes from the roster", () => {
  const migration = source("supabase/migrations/20261219220200_team_leader_from_downline.sql");
  const crm = source("src/pages/DashboardCRM.tsx");
  const facts = source("src/hooks/useTeamFacts.ts");
  const auth = source("src/hooks/useAuth.ts");

  it("defines leadership as an active agent with an active downline on either link", () => {
    const fn = migration.slice(migration.indexOf("create or replace function public.fn_is_team_leader()"));
    const body = fn.slice(0, fn.indexOf("$function$;"));
    expect(body).toContain("d.manager_id = lead.id or d.invited_by_manager_id = lead.id");
    expect(body).toContain("lead.user_id = auth.uid()");
    expect(body).toContain("d.id <> lead.id");
    expect(body).toContain("lead.status::text = 'active'");
    expect(body).toContain("d.status::text = 'active'");
    expect(migration).toContain("revoke all on function public.fn_is_team_leader() from public, anon;");
  });

  it("opens only the downline-scoped team RPCs, never the manager role itself", () => {
    for (const fn of ["fn_team_reader", "fn_team_lead_agent_id", "team_checkin_workspace", "save_team_checkin", "team_dashboard_contacts", "fn_agent_states_bulk"]) {
      expect(migration).toContain(`CREATE OR REPLACE FUNCTION public.${fn}(`);
    }
    expect(migration).not.toMatch(/insert\s+into\s+public\.user_roles/i);
    expect(migration).not.toMatch(/\bdelete\s+from\b/i);
    // The states read, unscoped for role holders, is downline-scoped for a role-less leader.
    expect(migration).toContain("or (public.fn_is_team_leader() and public.apex_can_read_agent(a.id)))");
    // The scoped workspace and check-in writer still check the person is on the caller's team.
    expect(migration).toContain("public.crm_can_read_agent_scope(p_agent_id) is not true");
  });

  it("the client reads the same function and gives leaders the check-in tools", () => {
    expect(auth).toContain('supabase.rpc("fn_is_team_leader" as never)');
    expect(auth).toContain("const isTeamLeader = isManager || leadsTeam;");
    expect(crm).toContain("const canLead = canManage || isTeamLeader === true;");
    expect(crm).toContain("useTeamFacts(team.contractingEnabled || isTeamLeader === true)");
    expect(crm).toContain("useTeamCheckins(null, canLead)");
    expect(crm).toContain("meetingEnabled={canLead}");
    expect(crm).toContain('mode === "deadlines" && canLead');
    expect(crm).toContain("checkin={canLead && team.row");
    expect(facts).toContain("Boolean(isTeamLeader)");
    // Role-gated edits stay on canManage: hide, login edit, talked and email are not opened by this change.
    expect(crm).toContain("onMarkTalked={canManage ?");
    expect(crm).toContain("onEmailFirstSteps={canManage ?");
  });
});
