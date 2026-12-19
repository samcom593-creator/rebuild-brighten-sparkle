import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { AccountMode } from "@/hooks/useAuth";
import {
  AGENT_CLOUD_ACCOUNT_NAV,
  AGENT_CLOUD_PRIMARY_NAV,
  filterAgentCloudNav,
  flattenAgentCloudNav,
  type AgentCloudNavViewer,
} from "@/components/layout/agentCloudNavigation";

const hrefs = (viewer: Partial<AgentCloudNavViewer> & { viewMode: AccountMode }) =>
  flattenAgentCloudNav(filterAgentCloudNav([...AGENT_CLOUD_PRIMARY_NAV, ...AGENT_CLOUD_ACCOUNT_NAV], { seesAll: false, ...viewer }))
    .map((link) => link.href.split("?")[0]);

const ROLE_ROUTES = ["/dashboard/recruiting/call-now", "/dashboard/recruiting", "/dashboard/recruits", "/admin/invite-links"];
const LEADER_PAGES = ["/dashboard/team-recovery", "/dashboard/contracts", "/dashboard/grow"];

// builders-2 / builders-7: every link a leader sees opens for them.
describe("leader navigation matches what the leader can open", () => {
  it("a manager-mode viewer without the manager role gets no link to a role-gated route", () => {
    const links = hrefs({ viewMode: "manager", isManager: false });
    for (const href of ROLE_ROUTES) expect(links).not.toContain(href);
    // The team pages that scope by downline still show.
    for (const href of LEADER_PAGES) expect(links).toContain(href);
  });

  it("a manager role holder keeps the recruiting links", () => {
    const links = hrefs({ viewMode: "manager", isManager: true });
    for (const href of ROLE_ROUTES) expect(links).toContain(href);
  });

  it("recruiters and VAs are unaffected by the manager-role check", () => {
    expect(hrefs({ viewMode: "recruiter" })).toContain("/dashboard/recruiting");
    expect(hrefs({ viewMode: "va" })).toContain("/dashboard/recruits");
  });

  it("a leader left in agent mode gets Team recovery, Contracts and Grow my team", () => {
    const leader = hrefs({ viewMode: "agent", leadsTeam: true });
    for (const href of LEADER_PAGES) expect(leader).toContain(href);
    for (const href of ROLE_ROUTES) expect(leader).not.toContain(href);
    const agent = hrefs({ viewMode: "agent", leadsTeam: false });
    for (const href of LEADER_PAGES) expect(agent).not.toContain(href);
  });

  it("both sidebars pass the leader signal, and never while previewing a role", () => {
    const read = (f: string) => fs.readFileSync(path.resolve(__dirname, `../../../${f}`), "utf8");
    expect(read("src/components/layout/GlobalSidebar.tsx")).toContain("leadsTeam: !isPreviewing && isTeamLeader");
    expect(read("src/components/layout/MobileBottomNav.tsx")).toContain("leadsTeam: !isPreviewing && isTeamLeader");
  });
});
