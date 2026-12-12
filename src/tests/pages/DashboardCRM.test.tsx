/**
 * My Team (src/pages/DashboardCRM.tsx), OVERHAUL-myteam 2026-10-31.
 *
 * Sam: "I literally just look at it and it gave me a full headache." These pin the page as people use it:
 * four numbers that each equal the list they open and add up to Everyone, one list in the order to work it
 * with each person's step in colour and words and one button, a merged duplicate shown as one person with
 * their sales, the lists that moved under More lists, the person card that now carries the training stage
 * and work days (every behaviour the old inline Overview pinned, kept on the card), the views that live in
 * the URL, and the loading, failed and empty states that never show a zero nobody counted.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RosterRow } from "@/lib/teamRoster";
import type { PersonFacts } from "@/lib/teamStage";
import type { TeamProfile } from "@/lib/teamProfile";
import { rosterRow } from "../helpers/teamRosterFixtures";
import { teamProfile } from "../helpers/teamProfileFixtures";
import { fakeTeamBackend, personFacts } from "../helpers/teamStageFixtures";

type Auth = { user: { id: string } | null; isAdmin: boolean; isManager: boolean; isVa: boolean; isVaManager: boolean; isLoading: boolean };
const auth = vi.hoisted(() => ({ current: null as unknown as Auth }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth.current }));
const identity = vi.hoisted(() => ({ agentId: "me" as string | null }));
vi.mock("@/hooks/useAgentIdentity", () => ({ useAgentIdentity: () => ({ agentId: identity.agentId }) }));
vi.mock("@/hooks/useBusinessToday", () => ({ useBusinessToday: () => "2026-10-31" }));
// The work-days editor refuses a start date before today; pin its today the way the old Overview test did.
vi.mock("@/lib/teamStage", async (orig) => { const real = await orig<typeof import("@/lib/teamStage")>(); return { ...real, phoenixToday: () => "2026-10-09" }; });
vi.mock("@/shared/realtime/useRealtimeTable", () => ({ useRealtimeTable: vi.fn() }));
vi.mock("@/hooks/useProductionRealtime", () => ({ useProductionRealtime: vi.fn() }));
vi.mock("@/hooks/usePortalLoginSender", () => ({ usePortalLoginSender: () => ({ sending: false, send: vi.fn() }) }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), message: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
// The other views and dialogs have their own tests; here they only need to show which one is open.
vi.mock("@/components/team/TeamAttendance", () => ({ TeamAttendance: () => <p>Attendance view</p> }));
vi.mock("@/components/team/BringBackList", () => ({ BringBackList: () => <p>Bring back view</p> }));
vi.mock("@/components/team/ContractingCallList", () => ({ ContractingCallList: () => <p>Contracting calls view</p> }));
vi.mock("@/components/contracting-review/ContractingReviewWorkspace", () => ({ ContractingReviewWorkspace: () => <p>Contracting review view</p> }));
vi.mock("@/components/dashboard/TeamEngagementPanel", () => ({ TeamEngagementPanel: () => <p>Logins view</p> }));
vi.mock("@/components/dashboard/ApplicationDetailSheet", () => ({ ApplicationDetailSheet: () => null }));
vi.mock("@/components/dashboard/DeactivateAgentDialog", () => ({ DeactivateAgentDialog: () => null }));
vi.mock("@/components/dashboard/AgentQuickEditDialog", () => ({ AgentQuickEditDialog: () => null }));

const db = vi.hoisted(() => ({
  roster: [] as Array<Record<string, unknown>>,
  profiles: [] as Array<Record<string, unknown>>,
  profilesError: null as string | null,
  canonical: [] as Array<{ agent_id: string; canonical_agent_id: string }>,
  agents: [] as Array<Record<string, unknown>>,
  updates: [] as Array<{ table: string; values: Record<string, unknown>; id: unknown }>,
  rosterError: null as string | null,
  rosterGate: null as Promise<void> | null,
  contactGate: null as Promise<void> | null,
  team: null as null | { rpc: (n: string, a?: Record<string, unknown>) => Promise<unknown> },
  calls: [] as string[],
}));
vi.mock("@/integrations/supabase/client", () => {
  const from = (table: string) => {
    if (table === "v_agent_canonical_map") db.calls.push(table);
    let rows: Array<Record<string, unknown>> = table === "v_agent_canonical_map" ? db.canonical : table === "agents" ? db.agents : [];
    let values: Record<string, unknown> | null = null;
    if (table === "applications") rows = [{ id: "app-ann" }];
    const chain = {
      select: () => chain,
      update: (v: Record<string, unknown>) => { values = v; return chain; },
      in: (col: string, list: unknown[]) => { rows = rows.filter((r) => list.includes(r[col])); return chain; },
      eq: (col: string, v: unknown) => {
        if (values) db.updates.push({ table, values, id: v });
        rows = rows.filter((r) => r[col] === v);
        return chain;
      },
      maybeSingle: () => Promise.resolve({ data: rows[0] ?? null, error: null }),
      then: (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) => Promise.resolve({ data: rows, error: null }).then(resolve, reject),
    };
    return chain;
  };
  const rpc = async (name: string, args?: Record<string, unknown>) => {
    db.calls.push(name);
    const roster = db.roster as Array<Record<string, unknown>>;
    switch (name) {
      case "crm_agent_roster":
        if (db.rosterGate) await db.rosterGate;
        return db.rosterError ? { data: null, error: { message: db.rosterError } } : { data: roster, error: null };
      case "crm_agent_sales_pulse":
        return { data: roster.map((r) => ({ agent_id: r.agent_id, today_alp: r.today_alp ?? 0, today_deals: r.today_deals ?? 0, selling_streak_days: r.selling_streak_days ?? 0 })), error: null };
      case "crm_agent_contacts":
        if (db.contactGate) await db.contactGate;
        return { data: roster.map((r) => ({ agent_id: r.agent_id, full_name: r.full_name, email: r.email, phone: r.phone })), error: null };
      case "crm_agent_free_leads_status":
        return { data: roster.map((r) => ({ agent_id: r.agent_id, qualifies: r.free_leads_qualified ?? false, reason: "", needed_for_qual: r.free_leads_needed_for_qual ?? null })), error: null };
      case "set_team_dashboard_contact":
        return { data: { agent_id: args?.p_agent_id, name: "Ann Lee", talked_at: new Date().toISOString() }, error: null };
      case "team_checkin_workspace":
        return { data: { today: "2026-10-31", deadlines: [], history: [], recent_checkins: [], due_count: 0, open_count: 0 }, error: null };
      case "crm_agent_profile_facts":
        return db.profilesError ? { data: null, error: { message: db.profilesError } } : { data: db.profiles, error: null };
      default:
        return db.team!.rpc(name, args);
    }
  };
  return { supabase: { from, rpc, functions: { invoke: vi.fn(async () => ({ data: { success: true }, error: null })) } } };
});

import DashboardCRM from "@/pages/DashboardCRM";

let fb: ReturnType<typeof fakeTeamBackend>;

// Synthetic people only. Shaped like Sam's team on 2026-10-31: some licensed with no sale yet, one gone quiet,
// one getting licensed, sellers, the owner's own row, a merged duplicate holding its person's sales, an inactive
// seat and a placeholder seat.
const ROWS: RosterRow[] = [
  rosterRow({ agent_id: "me", full_name: "Sam Owner", tenure_days: 268, l30_deals: 3, l30_alp: 9456, lifetime_deals: 60, last_posted_date: "2026-10-16", phone: "+16025550100", manager_id: null, manager_name: null }),
  rosterRow({ agent_id: "ann", full_name: "Ann Lee", license_status: "licensed", tenure_days: 12, phone: "+16025550101", manager_id: "me", manager_name: "Sam Owner" }),
  rosterRow({ agent_id: "bo", full_name: "Bo Chen", license_status: "licensed", tenure_days: 40, phone: "+16025550102", manager_id: "m2", manager_name: "Mia Manager" }),
  rosterRow({ agent_id: "q1", full_name: "Quinn Quiet", tenure_days: 120, lifetime_deals: 4, lifetime_alp: 6000, last_posted_date: "2026-09-16", phone: "+16025550103" }),
  rosterRow({ agent_id: "l1", full_name: "Lee Learner", license_status: "unlicensed", license_progress: "passed_test", tenure_days: 20, phone: "+16025550104" }),
  rosterRow({ agent_id: "s1", full_name: "Sal Seller", tenure_days: 90, l30_deals: 2, l30_alp: 12000, lifetime_deals: 9, today_deals: 1, today_alp: 1500, last_posted_date: "2026-10-31", phone: "+16025550105" }),
  rosterRow({ agent_id: "canon", full_name: "Cara Canon", license_status: "licensed", tenure_days: 57, phone: "+16025550106" }),
  rosterRow({ agent_id: "twin", full_name: "Cara Canon", l30_deals: 6, l30_alp: 14346.12, mtd_alp: 14346.12, lifetime_deals: 11, last_posted_date: "2026-10-30", phone: null }),
  rosterRow({ agent_id: "i1", full_name: "Ira Inactive", status: "inactive" }),
  rosterRow({ agent_id: "g1", full_name: "GHOST seat", is_sync_only: true, license_status: "unlicensed", phone: null, email: null }),
];
const FACTS: PersonFacts[] = [
  personFacts({ id: "ann" }),
  personFacts({ id: "bo", stage: "training", schedule_set: true, weekdays: [1, 3, 5], access: { has_login: true, invitation: "accepted" } }),
  personFacts({ id: "me", stage: "released_in_field", schedule_set: true, weekdays: [1, 2, 3, 4, 5], access: { has_login: true, invitation: "none" } }),
  personFacts({ id: "q1", access: { has_login: true, invitation: "none" } }),
  personFacts({ id: "l1", stage: "online_training", access: { has_login: true, invitation: "accepted" } }),
  personFacts({ id: "s1", stage: "released_in_field", access: { has_login: true, invitation: "none" } }),
  personFacts({ id: "canon", stage: "online_training", access: { has_login: true, invitation: "accepted" } }),
];
// MP-TEAM-PROFILE-FACTS (2026-11-27): state, Instagram, Ethos, carriers and sign-in per person. Synthetic.
const ethos = (source: TeamProfile["ethos_source"], since = "2026-10-19") => ({ ethos_back: true, ethos_source: source, ethos_since: since });
const PROFILES: TeamProfile[] = [
  teamProfile({ agent_id: "me", home_state: "AZ", ...ethos("ethos_hierarchy"), carriers: [{ carrier: "Ethos", status: "active", source: "ethos_hierarchy", as_of: "2026-10-19", active: true }], carriers_active: 1, sold_carriers: [{ carrier: "Foresters", deals: 40, alp: 90000, last_posted: "2026-10-16" }] }),
  teamProfile({ agent_id: "ann", home_state: "WI", home_state_source: "application", last_sign_in_at: null }),
  teamProfile({ agent_id: "bo", home_state: "TX", home_state_source: "profile", instagram: "bo.sells", ...ethos("ethos_hierarchy"), last_sign_in_at: "2026-10-30T15:00:00Z",
    carriers: [{ carrier: "Ethos", status: "active", source: "ethos_hierarchy", as_of: "2026-10-19", active: true }, { carrier: "Aflac", status: "confirmed", source: "review", as_of: "2026-10-09", active: true }], carriers_active: 2 }),
  teamProfile({ agent_id: "q1", home_state: "WI", sold_carriers: [{ carrier: "Ethos", deals: 4, alp: 6000, last_posted: "2026-09-16" }] }),
  teamProfile({ agent_id: "l1", home_state: "WI", last_sign_in_at: null }),
  teamProfile({ agent_id: "s1", home_state: "AZ", ...ethos("review_mark", "2026-10-01"), carriers: [{ carrier: "Ethos", status: "confirmed", source: "review", as_of: "2026-10-01", active: true }], carriers_active: 1, sold_carriers: [{ carrier: "Ethos", deals: 9, alp: 30000, last_posted: "2026-10-31" }] }),
  teamProfile({ agent_id: "canon", home_state: "FL", carriers: [{ carrier: "Aflac", status: "submitted", source: "agentlink", as_of: "2026-05-16", active: false }], carriers_active: 0 }),
];

function LocationProbe() {
  const location = useLocation();
  return <p data-testid="location">{`${location.pathname}${location.search}`}</p>;
}

function renderPage(path = "/dashboard/team") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <DashboardCRM />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** The value of a scoreboard tile, read from its button. */
function tileValue(label: string): string {
  const board = screen.getByRole("region", { name: "Team numbers" });
  const tile = within(board).getByRole("button", { name: new RegExp(`^${label}`) });
  return within(tile).getAllByText(/^(\d[\d,]*|—)$/)[0].textContent ?? "";
}
/** The names on the list, in order. */
function shownNames(): string[] {
  const list = screen.getByRole("list", { name: /./ });
  return within(list).getAllByRole("listitem").map((li) => {
    const button = within(li).getAllByRole("button")[0];
    return document.getElementById(button.getAttribute("aria-labelledby") ?? "")?.textContent ?? "";
  });
}
const rowOf = (name: string) => within(screen.getByText(name, { selector: "[id$='-name']" }).closest("li") as HTMLElement);
const card = () => within(screen.getByRole("dialog"));
/** The person card, once it has opened (it opens when the roster has loaded and names the person in the URL). */
const openCard = async () => within(await screen.findByRole("dialog"));

beforeEach(() => {
  auth.current = { user: { id: "u-sam" }, isAdmin: true, isManager: false, isVa: false, isVaManager: false, isLoading: false };
  identity.agentId = "me";
  db.roster = ROWS.map((r) => ({ ...r }));
  db.canonical = ROWS.map((r) => ({ agent_id: r.agent_id, canonical_agent_id: r.agent_id === "twin" ? "canon" : r.agent_id }));
  db.agents = [{ id: "ann", source_application_id: "app-ann" }];
  db.profiles = PROFILES.map((p) => ({ ...p }));
  db.profilesError = null;
  db.updates = [];
  db.rosterError = null;
  db.rosterGate = null;
  db.contactGate = null;
  db.calls = [];
  fb = fakeTeamBackend(FACTS, []);
  db.team = fb;
  Object.values(toast).forEach((f) => f.mockClear());
});

describe("My Team: four numbers, one list", () => {
  it("starts resolving merged people while contacts load and only shows the complete list", async () => {
    let finishContacts!: () => void;
    db.contactGate = new Promise<void>((resolve) => { finishContacts = resolve; });
    renderPage();
    await waitFor(() => expect(db.calls).toContain("v_agent_canonical_map"));
    expect(screen.queryByText("Ann Lee")).not.toBeInTheDocument();
    await act(async () => finishContacts());
    await screen.findByText("Ann Lee");
    expect(shownNames()).toHaveLength(7);
  });

  it("shows four numbers that each equal the list they open, and they add up to Everyone", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    expect(tileValue("No sale yet")).toBe("2");
    expect(tileValue("Gone quiet")).toBe("1");
    // MP-TEAM-DROP-OFF: the first tile is Talk to first (never talked to, or too long, for where they are);
    // Ann, Bo and Lee have never been talked to and have no sale, Quinn went quiet. Getting licensed moved to More lists.
    expect(tileValue("Talk to first")).toBe("4");
    expect(tileValue("Selling")).toBe("3");
    expect(screen.getByRole("button", { name: /^Everyone\s*7$/ })).toHaveAttribute("aria-pressed", "true");
    expect(shownNames()).toHaveLength(7);

    const board = screen.getByRole("region", { name: "Team numbers" });
    fireEvent.click(within(board).getByRole("button", { name: /^No sale yet/ }));
    expect(within(board).getByRole("button", { name: /^No sale yet/ })).toHaveAttribute("aria-pressed", "true");
    expect(shownNames()).toEqual(["Ann Lee", "Bo Chen"]);
    expect(screen.getByTestId("location").textContent).toContain("list=no_sale");
    fireEvent.click(within(board).getByRole("button", { name: /^Selling/ }));
    expect(shownNames()).toEqual(["Cara Canon", "Sal Seller", "Sam Owner (you)"]);
    expect(screen.getByText(/\$35\.8K ALP in 30 days/)).toBeInTheDocument();
    // Tapping the list that is on goes back to Everyone.
    fireEvent.click(within(board).getByRole("button", { name: /^Selling/ }));
    expect(shownNames()).toHaveLength(7);
  });

  it("lists everyone in the order to work them: highest drop-off risk first, then the step order; your own row is never ranked", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    // Nobody in the fixture has been talked to. Ann, Bo (no sale) and Lee (licensing) score the same and keep the
    // step order; Quinn (gone quiet) weighs less; the sellers least; Sam's own row is excluded from the ranking.
    expect(shownNames()).toEqual(["Ann Lee", "Bo Chen", "Lee Learner", "Quinn Quiet", "Cara Canon", "Sal Seller", "Sam Owner (you)"]);
  });

  it("each row says the step in words beside its colour, one fact, and offers Call, Text, Talked, Meet and Links", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    expect(rowOf("Ann Lee").getByText("No sale yet")).toBeInTheDocument();
    expect(rowOf("Ann Lee").getByText(/On the team 12 days/)).toBeInTheDocument();
    expect(rowOf("Ann Lee").getByText("No login yet")).toBeInTheDocument();
    expect(rowOf("Quinn Quiet").getByText("Gone quiet")).toBeInTheDocument();
    expect(rowOf("Quinn Quiet").getByText(/Last sale 45 days ago/)).toBeInTheDocument();
    expect(rowOf("Lee Learner").getByText("Getting licensed")).toBeInTheDocument();
    expect(rowOf("Lee Learner").getByText(/Passed the test/)).toBeInTheDocument();
    expect(rowOf("Sal Seller").getByText(/Sold today · \$12\.0K in 30 days/)).toBeInTheDocument();
    expect(rowOf("Bo Chen").getByText("Training")).toBeInTheDocument();
    expect(rowOf("Bo Chen").getByText("Upline Mia Manager")).toBeInTheDocument();
    // Your own downline's upline is you, so it is not repeated on their row.
    expect(rowOf("Ann Lee").queryByText(/Upline/)).toBeNull();
    for (const li of within(screen.getByRole("list", { name: "Everyone" })).getAllByRole("listitem")) {
      const actions = within(li).queryAllByRole("link").length + within(li).getAllByRole("button").length - 1; // minus the row itself
      // Your own row only opens your card; everyone else with a phone gets Call, Text, Talked, Meet and Links.
      const isMe = within(li).queryByText("(you)") !== null;
      // Someone with no login, never in, or 3+ days away also gets Text login (2026-12-08).
      const nudged = within(li).queryByRole("link", { name: /their login link/ }) !== null;
      expect(actions).toBe(isMe ? 2 : nudged ? 6 : 5);
    }
    // No contracting status, overdue wording or follow-up plan on any row.
    expect(within(screen.getByRole("list", { name: "Everyone" })).queryByText(/overdue|behind|follow-up|first contract|agentlink/i)).toBeNull();
  });

  it("Meet opens the named person's check-in and Fireflies capture", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    fireEvent.click(rowOf("Ann Lee").getByRole("button", { name: "Meet with Ann Lee" }));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(card().getByRole("heading", { name: "Ann Lee" })).toBeInTheDocument();
    expect(card().getByRole("link", { name: "Record with Fireflies" })).toHaveAttribute("href", "https://app.fireflies.ai/");
  });

  it("Call dials and opens the person's card; dialing records nothing", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    const call = rowOf("Ann Lee").getByRole("link", { name: /^Call Ann Lee at/ });
    expect(call.getAttribute("href")).toMatch(/voice\.google\.com|^tel:/);
    fireEvent.click(call);
    await waitFor(() => expect(screen.getByTestId("location").textContent).toContain("person=ann"));
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    expect(card().getByRole("heading", { name: "Ann Lee" })).toBeInTheDocument();
    expect(card().getByText("No sale yet")).toBeInTheDocument();
    expect(fb.calls("set_agent_stage")).toHaveLength(0);
    expect(db.updates).toHaveLength(0);
  });

  it("sellers get Call too; your own row opens the card; the row itself still opens the card", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    // MP-TEAM-DROP-OFF: every on-team person with a phone can be called, texted and marked talked to.
    expect(rowOf("Sal Seller").getByRole("link", { name: /^Call Sal Seller/ })).toBeInTheDocument();
    expect(rowOf("Sal Seller").getByRole("link", { name: "Text Sal Seller" })).toBeInTheDocument();
    expect(rowOf("Sam Owner").getByRole("button", { name: "Open Sam Owner" })).toBeInTheDocument();
    expect(rowOf("Sam Owner").getByText("(you)")).toBeInTheDocument();
    fireEvent.click(rowOf("Sal Seller").getByRole("button", { name: "Sal Seller" }));
    await waitFor(() => expect(screen.getByTestId("location").textContent).toContain("person=s1"));
  });

  it("shows a merged duplicate as one person, with the sales the duplicate held", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    expect(screen.getAllByText("Cara Canon", { selector: "[id$='-name']" })).toHaveLength(1);
    expect(rowOf("Cara Canon").getByText("Selling")).toBeInTheDocument();
    expect(rowOf("Cara Canon").getByText(/\$14\.3K in 30 days/)).toBeInTheDocument();
    expect(db.calls).toContain("crm_agent_roster");
  });

  it("opens recent hires directly from the roster and lists the newest first", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    const recentHires = screen.getByRole("button", { name: /Recent hires.*2/ });
    fireEvent.click(recentHires);
    expect(recentHires).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("location")).toHaveTextContent("?list=new_hires");
    expect(shownNames()).toEqual(["Ann Lee", "Lee Learner"]);
    fireEvent.click(recentHires);
    expect(recentHires).toHaveAttribute("aria-pressed", "false");
    expect(shownNames()).toContain("Bo Chen");
  });

  it("keeps placeholder seats and inactive people off Everyone and under More lists, each list with its count", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    expect(screen.queryByText("GHOST seat")).toBeNull();
    expect(screen.queryByText("Ira Inactive")).toBeNull();
    fireEvent.keyDown(screen.getByRole("button", { name: "More lists" }), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitem").map((m) => m.textContent);
    expect(items).toEqual([
      "Getting licensed1", "Ethos contract verified3", "Licensed, Ethos contract unverified3", "Licensed, no carrier contracts3", "Never signed in2",
      "Free leads now0", "Close to free leads0", "No login yet1", "Training stage not set2",
      "No work days set5", "Not active1", "Placeholder seats1",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Placeholder seats/ }));
    const trigger = screen.getByRole("button", { name: "More lists: Placeholder seats" });
    expect(trigger.textContent).toContain("1");
    expect(shownNames()).toEqual(["GHOST seat"]);
    expect(rowOf("GHOST seat").getByText("Placeholder seat")).toBeInTheDocument();
    expect(rowOf("GHOST seat").getByText(/Not a person/)).toBeInTheDocument();
    expect(rowOf("GHOST seat").queryByRole("link", { name: /^Call/ })).toBeNull();
  });

  // MP-TEAM-PROFILE-FACTS (2026-11-27). Sam: "see what contracts they have back ... if they have Ethos back already ...
  // if there's an Instagram account ... their last sign in ... a filter to see which one of those guys I can filter by state."
  it("every row carries the Ethos contract, carrier contracts, what they sold, state, Instagram and last sign-in", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    const bo = rowOf("Bo Chen");
    expect(bo.getByText("Ethos contract verified")).toBeInTheDocument();
    expect(bo.getByText("Contracts: Ethos, Aflac")).toBeInTheDocument();
    expect(bo.getByText("TX")).toBeInTheDocument();
    expect(bo.getByText("@bo.sells")).toBeInTheDocument();
    expect(bo.getByText(/^Signed in /)).toBeInTheDocument();
    const ann = rowOf("Ann Lee");
    expect(ann.getByText("Ethos contract unverified")).toBeInTheDocument();
    expect(ann.getByText("No carrier contracts on file")).toBeInTheDocument();
    expect(ann.getByText("WI")).toBeInTheDocument();
    expect(ann.getByText("Never signed in")).toBeInTheDocument();
    // Still getting licensed: no Ethos line, because they cannot have it yet.
    expect(rowOf("Lee Learner").queryByText(/Ethos/)).toBeNull();
    expect(rowOf("Quinn Quiet").getByText("Sold $6.0K lifetime with Ethos")).toBeInTheDocument();
  });

  it("?state=WI narrows the people and the numbers to Wisconsin; Clear filters brings everyone back", async () => {
    renderPage("/dashboard/team?state=WI");
    await screen.findByText("Ann Lee");
    expect(shownNames()).toEqual(["Ann Lee", "Lee Learner", "Quinn Quiet"]);
    expect(tileValue("No sale yet")).toBe("1");
    expect(tileValue("Gone quiet")).toBe("1");
    expect(screen.getByText(/3 people/)).toBeInTheDocument();
    expect(screen.getByText("in Wisconsin")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Filter by state" })).toHaveTextContent("Wisconsin (3)");
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByTestId("location").textContent).not.toContain("state=");
    expect(shownNames()).toHaveLength(7);
  });

  it("the Ethos chips narrow to who has it back and who has nothing on file, and live in the URL", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    fireEvent.click(screen.getByRole("button", { name: "Ethos contract unverified" }));
    expect(screen.getByTestId("location").textContent).toContain("ethos=none");
    // Licensed only, highest drop-off risk first: Cara is selling (her merged duplicate holds the sales), so she is last.
    expect(shownNames()).toEqual(["Ann Lee", "Quinn Quiet", "Cara Canon"]);
    fireEvent.click(screen.getByRole("button", { name: "Ethos contract verified" }));
    expect(screen.getByTestId("location").textContent).toContain("ethos=back");
    expect(shownNames()).toEqual(["Bo Chen", "Sal Seller", "Sam Owner (you)"]);
    expect(screen.getByText("with verified Ethos contracts")).toBeInTheDocument();
  });

  it("when the profile facts fail, everyone is still listed, the filters wait, and the lists built on them read —", async () => {
    db.profilesError = "timeout";
    renderPage();
    await screen.findByText("Ann Lee");
    expect(await screen.findByText(/State, Instagram, contracts and sign-in did not load/)).toBeInTheDocument();
    expect(shownNames()).toHaveLength(7);
    expect(screen.getByRole("button", { name: "Ethos contract verified" })).toBeDisabled();
    fireEvent.keyDown(screen.getByRole("button", { name: "More lists" }), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /^Ethos contract verified/ }).textContent).toBe("Ethos contract verified—");
  });

  it("the person card shows the contracts and details, with where each fact came from", async () => {
    renderPage("/dashboard/team?person=bo");
    const c = await openCard();
    expect(c.getByRole("heading", { name: "Contracts and details" })).toBeInTheDocument();
    expect(c.getByText(/Ethos hierarchy export · Oct 19/)).toBeInTheDocument();
    expect(c.getByText("Aflac")).toBeInTheDocument();
    expect(c.getByRole("link", { name: "@bo.sells" })).toHaveAttribute("href", "https://www.instagram.com/bo.sells/");
    expect(c.getByText(/from their profile/)).toBeInTheDocument();
  });

  it("search narrows the list and the numbers alike", async () => {
    renderPage();
    await screen.findByText("Ann Lee");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search your team" }), { target: { value: "chen" } });
    expect(shownNames()).toEqual(["Bo Chen"]);
    // The numbers count to their new value, so read them once they settle.
    await waitFor(() => expect(tileValue("No sale yet")).toBe("1"));
    await waitFor(() => expect(tileValue("Selling")).toBe("0"));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search your team" }), { target: { value: "nobody here" } });
    expect(screen.getByText("Nobody here matches “nobody here”")).toBeInTheDocument();
  });
});

describe("My Team: the person card manages the training stage and work days", () => {
  it("shows the stage ('Stage not set' is visible), the work-day summary and an honest access line", async () => {
    renderPage("/dashboard/team?person=ann");
    const ann = await openCard();
    await waitFor(() => expect(ann.getAllByText("Stage not set").length).toBeGreaterThan(0));
    expect(ann.getAllByText("Schedule not set").length).toBeGreaterThan(0);
    expect(ann.getByText("No login yet")).toBeInTheDocument();
  });

  it("shows a set stage, the days they work and that they have signed in before", async () => {
    renderPage("/dashboard/team?person=bo");
    const bo = await openCard();
    await waitFor(() => expect((bo.getByRole("combobox", { name: "Stage for Bo Chen" }) as HTMLSelectElement).value).toBe("training"));
    expect(bo.getAllByText("Mon, Wed, Fri · 3 days/week").length).toBeGreaterThan(0);
    expect(bo.getByText("Signed in before")).toBeInTheDocument();
  });

  it("the stage selector offers exactly the three labels, saves at once with the state the screen believed, and offers Undo", async () => {
    renderPage("/dashboard/team?person=bo");
    const sel = await (await openCard()).findByRole("combobox", { name: "Stage for Bo Chen" }) as HTMLSelectElement;
    expect(Array.from(sel.options).map((o) => o.textContent)).toEqual(["Online training", "Training", "Released in field"]);
    fireEvent.change(sel, { target: { value: "released_in_field" } });
    await waitFor(() => expect(fb.calls("set_agent_stage")).toHaveLength(1));
    expect(fb.calls("set_agent_stage")[0].args).toEqual({ p_agent_id: "bo", p_stage: "released_in_field", p_expected: "training" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Bo Chen: Released in field", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) })));
    const undo = (toast.success.mock.calls[0][1] as { action: { onClick: () => void } }).action.onClick;
    await act(async () => { undo(); });
    await waitFor(() => expect(fb.calls("set_agent_stage").at(-1)!.args).toMatchObject({ p_stage: "training", p_expected: "released_in_field" }));
  });

  it("an unset stage sends 'expect unset' and the placeholder option disappears once set", async () => {
    renderPage("/dashboard/team?person=ann");
    const sel = await (await openCard()).findByRole("combobox", { name: "Stage for Ann Lee" }) as HTMLSelectElement;
    expect(sel.options[0].textContent).toBe("Stage not set");
    fireEvent.change(sel, { target: { value: "online_training" } });
    await waitFor(() => expect(fb.calls("set_agent_stage")[0].args).toEqual({ p_agent_id: "ann", p_stage: "online_training", p_expect_unset: true }));
    await waitFor(() => expect((card().getByRole("combobox", { name: "Stage for Ann Lee" }) as HTMLSelectElement).options[0].textContent).toBe("Online training"));
  });

  it("a stage save that does not land goes back to the previous value and says so", async () => {
    renderPage("/dashboard/team?person=bo");
    const sel = await (await openCard()).findByRole("combobox", { name: "Stage for Bo Chen" });
    fb.state.failNext = { name: "set_agent_stage" };
    let release!: () => void;
    fb.state.gate = { name: "team_people_facts", promise: new Promise<void>((r) => { release = r; }) };
    fireEvent.change(sel, { target: { value: "online_training" } });
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.error.mock.calls[0][0]).toMatch(/did not save\. It is back to Training/);
    expect((card().getByRole("combobox", { name: "Stage for Bo Chen" }) as HTMLSelectElement).value).toBe("training");
    fb.state.gate = null; release();
  });

  it("work days: five weekday checkboxes, a live preview, and a save that sends the chosen days effective today", async () => {
    renderPage("/dashboard/team?person=ann");
    await (await openCard()).findByRole("combobox", { name: "Stage for Ann Lee" });
    // Scope to the workdays editor's boxes: the card legitimately carries other
    // checkboxes (e.g. the recruiting-system enrollment toggle), and this test
    // owns only the five weekday ones.
    const boxes = card().getAllByRole("checkbox").filter((b) => /for Ann Lee$/.test(b.getAttribute("aria-label") ?? ""));
    expect(boxes.map((b) => b.getAttribute("aria-label"))).toEqual(["Monday for Ann Lee", "Tuesday for Ann Lee", "Wednesday for Ann Lee", "Thursday for Ann Lee", "Friday for Ann Lee"]);
    fireEvent.click(boxes[0]); fireEvent.click(boxes[2]); fireEvent.click(boxes[4]);
    expect(card().getByText("Preview: Mon, Wed, Fri · 3 days/week")).toBeInTheDocument();
    fireEvent.click(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(fb.calls("set_work_commitment")).toHaveLength(1));
    expect(fb.calls("set_work_commitment")[0].args).toEqual({ p_agent_id: "ann", p_weekdays: [1, 3, 5], p_expect_unset: true });
    await waitFor(() => expect(card().getAllByText("Mon, Wed, Fri · 3 days/week").length).toBeGreaterThan(0));
  });

  it("work days can take effect on a later date, and the next schedule is shown without changing today's", async () => {
    renderPage("/dashboard/team?person=bo");
    await (await openCard()).findByRole("combobox", { name: "Stage for Bo Chen" });
    fireEvent.click(card().getByRole("checkbox", { name: "Tuesday for Bo Chen" }));
    fireEvent.change(card().getByLabelText(/Start date for Bo Chen/), { target: { value: "2026-10-20" } });
    let release!: () => void;
    fb.state.gate = { name: "team_people_facts", promise: new Promise<void>((r) => { release = r; }) };
    fireEvent.click(card().getByRole("button", { name: "Save from 2026-10-20" }));
    await waitFor(() => expect(fb.calls("set_work_commitment")[0].args).toEqual({ p_agent_id: "bo", p_weekdays: [1, 2, 3, 5], p_effective_from: "2026-10-20", p_expected: [1, 3, 5] }));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(card().getAllByText("Mon, Wed, Fri · 3 days/week").length).toBeGreaterThan(0);
    expect(card().queryByText("Mon, Tue, Wed, Fri · 4 days/week")).toBeNull();
    fb.state.gate = null; release();
    await waitFor(() => expect(card().getByText("From 2026-10-20: Mon, Tue, Wed, Fri · 4 days/week")).toBeInTheDocument());
  });

  it("keeps selected days after a failed save and allows an explicit discard", async () => {
    renderPage("/dashboard/team?person=ann");
    await (await openCard()).findByRole("combobox", { name: "Stage for Ann Lee" });
    fireEvent.click(card().getByRole("checkbox", { name: "Monday for Ann Lee" }));
    fb.state.failNext = { name: "set_work_commitment" };
    fireEvent.click(card().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(card().getByText("Schedule did not save. Your selected days are still here; try again.")).toHaveAttribute("role", "alert"));
    expect(card().getByRole("checkbox", { name: "Monday for Ann Lee" })).toBeChecked();
    fireEvent.click(card().getByRole("button", { name: "Discard edit" }));
    expect(card().getByRole("checkbox", { name: "Monday for Ann Lee" })).not.toBeChecked();
  });

  it("a VA sees the card but cannot change a stage or schedule", async () => {
    auth.current = { ...auth.current, isAdmin: false, isVa: true };
    renderPage("/dashboard/team?person=ann");
    await screen.findByRole("dialog");
    await waitFor(() => expect(card().getAllByText("Stage not set").length).toBeGreaterThan(0));
    expect(card().queryByRole("combobox", { name: /Stage for/ })).toBeNull();
    expect(card().queryByRole("checkbox")).toBeNull();
    expect(card().queryByRole("button", { name: "Mark checked in" })).toBeNull();
  });

  it("gives anyone with a direct report a way to call their team, and the owner none because Call now is already in the menu", async () => {
    auth.current = { ...auth.current, isAdmin: false };
    const first = renderPage();
    const link = await screen.findByRole("link", { name: /Call my team/ });
    expect(link.getAttribute("href")).toBe("/dashboard/recruiting/call-now?lane=team");
    first.unmount();

    identity.agentId = "bo";
    const second = renderPage();
    await screen.findByRole("region", { name: "Team numbers" });
    expect(screen.queryByRole("link", { name: /Call my team/ })).toBeNull();
    second.unmount();

    identity.agentId = "me";
    auth.current = { ...auth.current, isAdmin: true };
    renderPage();
    await screen.findByRole("region", { name: "Team numbers" });
    expect(screen.queryByRole("link", { name: /Call my team/ })).toBeNull();
  });

  it("lets a direct hire without an application be marked talked", async () => {
    db.agents = [{ id: "ann", source_application_id: null }];
    renderPage("/dashboard/team?person=ann");
    fireEvent.click(await (await openCard()).findByRole("button", { name: "Mark checked in" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Ann Lee marked checked in"));
    expect(db.calls).toContain("set_team_dashboard_contact");
    expect(db.updates).toEqual([]);
  });

  it("Mark checked in writes the time to the person's application and says so", async () => {
    renderPage("/dashboard/team?person=ann");
    fireEvent.click(await (await openCard()).findByRole("button", { name: "Mark checked in" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Ann Lee marked checked in"));
    expect(db.updates).toEqual([{ table: "applications", values: { last_contacted_at: expect.any(String) }, id: "app-ann" }]);
  });
});

describe("My Team: honest states", () => {
  it("while the team loads, the numbers read — and the list is a skeleton, never placeholder money", async () => {
    let release!: () => void;
    db.rosterGate = new Promise<void>((r) => { release = r; });
    renderPage();
    expect(screen.getByLabelText("Loading your team")).toBeInTheDocument();
    expect(tileValue("No sale yet")).toBe("—");
    expect(tileValue("Selling")).toBe("—");
    expect(screen.queryByText(/\$/)).toBeNull();
    release();
    await screen.findByText("Ann Lee");
  });

  it("a failed roster read says so with Try again; it never shows an empty team", async () => {
    db.rosterError = "canceling statement due to statement timeout";
    renderPage();
    expect(await screen.findByText("Your team did not load")).toBeInTheDocument();
    expect(screen.getByText("The numbers are hidden because your team did not load.")).toBeInTheDocument();
    expect(tileValue("No sale yet")).toBe("—");
    expect(screen.queryByText("Nobody on your team yet")).toBeNull();
    db.rosterError = null;
    fireEvent.click(screen.getByRole("button", { name: /Try again/ }));
    expect(await screen.findByText("Ann Lee")).toBeInTheDocument();
  });

  it("failed team facts are a notice with Try again; everyone is still listed and those lists read —", async () => {
    fb.state.readError = "timeout";
    renderPage();
    await screen.findByText("Ann Lee");
    expect(await screen.findByText(/Training stage, work days and logins did not load/)).toBeInTheDocument();
    expect(shownNames()).toHaveLength(7);
    fireEvent.keyDown(screen.getByRole("button", { name: "More lists" }), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /No login yet/ }).textContent).toBe("No login yet—");
  });

  it("an empty team says so and offers the way to grow it", async () => {
    db.roster = [];
    db.canonical = [];
    renderPage();
    expect(await screen.findByText("Nobody on your team yet")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Invite an agent/ })).toHaveAttribute("href", "/admin/invite-links");
    expect(screen.queryByRole("region", { name: "Team numbers" })).toBeNull();
  });
});

describe("My Team: who sees what", () => {
  it("an agent sees their own team: no view tabs, no team-facts lists, and the facts are never read", async () => {
    auth.current = { user: { id: "u-agent" }, isAdmin: false, isManager: false, isVa: false, isVaManager: false, isLoading: false };
    identity.agentId = "ann";
    renderPage("/dashboard/team?view=attendance&list=no_login");
    await screen.findByText("Bo Chen");
    expect(screen.queryByRole("group", { name: "Team view" })).toBeNull();
    expect(screen.queryByText("Attendance view")).toBeNull();
    expect(screen.getByRole("button", { name: /^Everyone/ })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(screen.getByRole("button", { name: "More lists" }), { key: "Enter" });
    const menu = await screen.findByRole("menu");
    expect(within(menu).queryByRole("menuitem", { name: /No login yet/ })).toBeNull();
    expect(fb.calls("team_people_facts")).toHaveLength(0);
    expect(rowOf("Ann Lee").getByText("(you)")).toBeInTheDocument();
  });

  it("the views live in the URL; the list's old name still lands on it, and Logins is the owner's alone", async () => {
    renderPage("/dashboard/team?view=attendance");
    expect(await screen.findByText("Attendance view")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Contracting calls" }));
    expect(await screen.findByText("Contracting calls view")).toBeInTheDocument();
    expect(screen.getByTestId("location").textContent).toContain("view=link");
    fireEvent.click(screen.getByRole("button", { name: "Logins" }));
    expect(await screen.findByText("Logins view")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Team" }));
    expect(await screen.findByText("Ann Lee")).toBeInTheDocument();
    expect(screen.getByTestId("location").textContent).not.toContain("view=");
  });

  it("a manager lands on the list from ?view=overview and has no Logins view", async () => {
    auth.current = { ...auth.current, isAdmin: false, isManager: true };
    renderPage("/dashboard/team?view=overview");
    expect(await screen.findByText("Ann Lee")).toBeInTheDocument();
    expect(within(screen.getByRole("group", { name: "Team view" })).queryByRole("button", { name: "Logins" })).toBeNull();
  });

  it("a manager asking for ?view=logins gets the list, not the owner's panel", async () => {
    auth.current = { ...auth.current, isAdmin: false, isManager: true };
    renderPage("/dashboard/team?view=logins");
    expect(await screen.findByText("Ann Lee")).toBeInTheDocument();
    expect(screen.queryByText("Logins view")).toBeNull();
  });
});
