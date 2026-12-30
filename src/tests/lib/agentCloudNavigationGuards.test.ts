import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AccountMode } from "@/hooks/useAuth";
import {
  AGENT_CLOUD_ACCOUNT_NAV,
  AGENT_CLOUD_PRIMARY_NAV,
  agentCloudBreadcrumb,
  filterAgentCloudNav,
  flattenAgentCloudNav,
  type AgentCloudNavGrant,
} from "@/components/layout/agentCloudNavigation";

const root = path.resolve(__dirname, "../../..");
const app = fs.readFileSync(path.join(root, "src/App.tsx"), "utf8");

function hrefsFor(viewMode: AccountMode): string[] {
  const entries = filterAgentCloudNav([...AGENT_CLOUD_PRIMARY_NAV, ...AGENT_CLOUD_ACCOUNT_NAV], { seesAll: false, viewMode });
  return flattenAgentCloudNav(entries).map((link) => link.href.split("?")[0]);
}

/** Roles a route's ProtectedRoute admits, read from App.tsx. null = open to every signed-in user. */
function guardFor(href: string): { open: boolean; managers: boolean; roles: string[] } {
  const line = app.split("\n").find((l) => l.includes(`path="${href}"`));
  if (!line) throw new Error(`no route for ${href}`);
  if (!line.includes("requireAdmin")) return { open: true, managers: false, roles: [] };
  const roles = /allowRoles=\{\[([^\]]*)\]\}/.exec(line)?.[1]?.match(/"([a-z_]+)"/g)?.map((r) => r.replace(/"/g, "")) ?? [];
  return { open: false, managers: line.includes("allowManagers"), roles };
}

describe("sidebar items only reach routes their audience can open", () => {
  // Mode -> the role that mode stands for in the route guards. agency_owner
  // does not imply the manager role, so it is checked as a plain agent.
  const MODE_ROLE: Record<string, { manager: boolean; role: string | null }> = {
    agent: { manager: false, role: null },
    agency_owner: { manager: false, role: null },
    manager: { manager: true, role: null },
    recruiter: { manager: false, role: "recruiter" },
    va: { manager: false, role: "va" },
    va_manager: { manager: false, role: "va_manager" },
  };

  for (const [mode, who] of Object.entries(MODE_ROLE)) {
    it(`${mode} sees no guarded page that refuses it`, () => {
      for (const href of hrefsFor(mode as AccountMode)) {
        const guard = guardFor(href);
        if (guard.open) continue;
        const admitted = (guard.managers && who.manager) || (who.role !== null && guard.roles.includes(who.role));
        expect({ mode, href, admitted }).toEqual({ mode, href, admitted: true });
      }
    });
  }

  it("offers Sold Calls only to a viewer holding the sold_calls grant (admins and Aisha), in her manager mode too", () => {
    const soldCalls = (grants?: ReadonlySet<AgentCloudNavGrant>) =>
      flattenAgentCloudNav(filterAgentCloudNav([...AGENT_CLOUD_PRIMARY_NAV, ...AGENT_CLOUD_ACCOUNT_NAV], { seesAll: false, viewMode: "manager", isManager: true, grants }))
        .some((link) => link.href === "/dashboard/sold-calls");
    expect(soldCalls()).toBe(false);
    expect(soldCalls(new Set())).toBe(false);
    expect(soldCalls(new Set<AgentCloudNavGrant>(["sold_calls"]))).toBe(true);
    const admin = flattenAgentCloudNav(filterAgentCloudNav([...AGENT_CLOUD_PRIMARY_NAV, ...AGENT_CLOUD_ACCOUNT_NAV], { seesAll: true, viewMode: "manager" }));
    expect(admin.some((link) => link.href === "/dashboard/sold-calls")).toBe(true);
  });

  it("shows team recordings to a recording reviewer without granting them to all managers", () => {
    const teamRecordings = (grants?: ReadonlySet<AgentCloudNavGrant>) =>
      flattenAgentCloudNav(filterAgentCloudNav(AGENT_CLOUD_PRIMARY_NAV, {
        seesAll: false, viewMode: "manager", isManager: true, grants,
      })).some(({ href }) => href === "/dashboard/recordings?view=team");
    expect(teamRecordings(new Set(["sold_calls"]))).toBe(false);
    expect(teamRecordings(new Set(["team_recordings"]))).toBe(true);
  });

  it("does not advertise admin-or-manager workflows to a grantee without the manager role", () => {
    const grants = new Set<AgentCloudNavGrant>(["sold_calls"]);
    for (const viewMode of ["agent", "agency_owner", "manager", "recruiter", "va"] as AccountMode[]) {
      const links = flattenAgentCloudNav(filterAgentCloudNav(AGENT_CLOUD_PRIMARY_NAV, { seesAll: false, isManager: false, viewMode, grants }));
      for (const href of ["/dashboard/sold-calls", "/dashboard/lead-manager", "/dashboard/retention", "/dashboard/social-command", "/dashboard/easy-resells", "/dashboard/call-training"]) {
        expect(links.map((link) => link.href)).not.toContain(href);
      }
    }
    // An actual manager may choose a producer account mode; the route still admits that role.
    const manager = flattenAgentCloudNav(filterAgentCloudNav(AGENT_CLOUD_PRIMARY_NAV, { seesAll: false, isManager: true, viewMode: "agent", grants }));
    expect(manager.map((link) => link.href)).toContain("/dashboard/lead-manager");
  });

  it("shows Money Inbox only to Sam with admin navigation, ahead of Launch Board", () => {
    const links = (isSam?: boolean, seesAll = true) =>
      flattenAgentCloudNav(filterAgentCloudNav(AGENT_CLOUD_PRIMARY_NAV, { seesAll, viewMode: "admin", isSam }))
        .map((link) => link.href);
    expect(links()).not.toContain("/dashboard/money-inbox");
    expect(links(false)).not.toContain("/dashboard/money-inbox");
    expect(links(true, false)).not.toContain("/dashboard/money-inbox");
    const samLinks = links(true);
    expect(samLinks).toContain("/dashboard/money-inbox");
    expect(samLinks.indexOf("/dashboard/money-inbox")).toBe(samLinks.indexOf("/dashboard/launch-board") - 1);
  });

  it("shows Unsubscribe only to Sam with admin navigation", () => {
    const links = (isSam?: boolean, seesAll = true) =>
      flattenAgentCloudNav(filterAgentCloudNav(AGENT_CLOUD_PRIMARY_NAV, { seesAll, viewMode: "admin", isSam }))
        .map((link) => link.href);
    expect(links()).not.toContain("/dashboard/unsubscribe");
    expect(links(false)).not.toContain("/dashboard/unsubscribe");
    expect(links(true, false)).not.toContain("/dashboard/unsubscribe");
    expect(links(true)).toContain("/dashboard/unsubscribe");
  });

  it("never offers a retired destination", () => {
    for (const mode of Object.keys(MODE_ROLE)) {
      const hrefs = hrefsFor(mode as AccountMode);
      for (const retired of ["/dashboard/quoter", "/dashboard/recruiting/interviews", "/dashboard/recruiting/follow-ups", "/dashboard/agencies", "/dashboard/scripts", "/dashboard/content"]) {
        expect(hrefs).not.toContain(retired);
      }
    }
  });

  it("gives a plain agent a recruiting action they can open", () => {
    expect(hrefsFor("agent")).toContain("/dashboard/referrals/new");
  });

  it.each(["agent", "manager", "agency_owner", "admin"] as AccountMode[])("gives %s one Finances entry and their own task destination", mode => {
    const links = flattenAgentCloudNav(filterAgentCloudNav([...AGENT_CLOUD_PRIMARY_NAV, ...AGENT_CLOUD_ACCOUNT_NAV], { seesAll: mode === "admin", viewMode: mode, isSam: mode === "admin" }));
    expect(links.filter(link => link.href === "/dashboard/finances").map(link => link.label)).toEqual(["Finances"]);
    expect(links.some(link => link.href === "/dashboard/my-commissions")).toBe(false);
    expect(links.some(link => link.href === "/dashboard/my-tasks")).toBe(true);
    expect(links.filter(link => link.href.startsWith("/dashboard/settings")).map(link => link.href)).toEqual(["/dashboard/settings"]);
    expect(links.some(link => link.href === "/dashboard/training/library")).toBe(true);
    expect(links.some(link => link.href === "/dashboard/training/sales-course")).toBe(false);
  });

  it("does not advertise Sam's routine to another admin", () => {
    const links = flattenAgentCloudNav(filterAgentCloudNav(AGENT_CLOUD_PRIMARY_NAV, { seesAll: true, viewMode: "admin", isSam: false }));
    expect(links.some(link => link.href === "/dashboard/my-day")).toBe(false);
    expect(links.some(link => link.href === "/dashboard/my-tasks")).toBe(true);
  });

  it("names detail routes by section, not by record id", () => {
    expect(agentCloudBreadcrumb("/dashboard/agents/3f2a9c1e-1111-4222-8333-444455556666")).toEqual(["Agents"]);
    expect(agentCloudBreadcrumb("/dashboard/contracting/requests")).toEqual(["Contracting", "Requests"]);
    expect(agentCloudBreadcrumb("/dashboard/contracting/history")).toEqual(["Contracting", "Intake history"]);
    expect(agentCloudBreadcrumb("/dashboard/help")).toEqual(["Support desk"]);
    // My Team shares its path with Grow's "Contracting review" link (?view=contracting); its crumb is its own name.
    expect(agentCloudBreadcrumb("/dashboard/team")).toEqual(["Team", "My Team"]);
    expect(agentCloudBreadcrumb("/dashboard/team", "?view=contracting")).toEqual(["Team", "Contracting review"]);
    expect(agentCloudBreadcrumb("/dashboard/help", "?tab=desk")).toEqual(["Support", "Support desk"]);
  });
});
