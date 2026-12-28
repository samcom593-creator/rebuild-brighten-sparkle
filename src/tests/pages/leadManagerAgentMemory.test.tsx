/**
 * Lead Manager remembers each agent (2026-12-08).
 *
 * Sam: "make it easier to import leads ... make me have to do less typing, make it easier to remember ...
 * different agents and their states, and their preferred states."
 *
 * Before this the drop form showed the license file, which was empty or out of date for most of the people leads
 * go to, so every drop meant picking the same states again from a list of 50; and the last agent's states stayed
 * selected when the next agent was picked. Now the agent comes first: tapping a name fills in their usual states,
 * the packs they were dropped before can be sent again in one tap, and nothing has to be typed.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  memory: vi.fn(),
  rows: [] as Array<Record<string, unknown>>,
}));

const MEMORY = [
  { user_id: "u-myles", licensed: ["HI", "IL", "KY", "LA", "OH", "SC"], states: ["KY", "SC", "IL", "HI"], usual: ["KY", "SC", "IL"], saved: false,
    unworked: 1027, live_leads: 1175, drops: 7, last_drop_at: "2026-12-09T01:02:24Z",
    recipes: [
      { pool: "dialer", limit: 200, at: "2026-12-08T22:48:58Z", filters: { sort: "tier", tiers: ["A"], states: ["KY", "SC", "IL"] } },
      { pool: "marketing", limit: 1000, at: "2026-12-09T01:02:24Z", filters: { sort: "tier", states: ["HI"], require_flags: ["veteran"] } },
    ] },
  { user_id: "u-danon", licensed: [], states: ["CA", "TX", "WI", "FL"], usual: ["CA", "TX"], saved: true,
    unworked: 53, live_leads: 68, drops: 16, last_drop_at: "2026-12-08T18:25:22Z", recipes: [] },
  { user_id: "u-new", licensed: [], states: [], usual: [], saved: false, unworked: 0, live_leads: 0, drops: 0, last_drop_at: null, recipes: [] },
];

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "owner" }, isAdmin: true, isLoading: false }) }));
vi.mock("@/integrations/supabase/client", () => {
  const rpc = (fn: string, args?: Record<string, unknown>) => {
    db.calls.push({ fn, args: args ?? {} });
    const ok = (data: unknown) => Promise.resolve({ data, error: null });
    switch (fn) {
      case "lead_pool_tiles": return ok({ marketing: { total: 195000, by_tier: { A: 70000 } }, dialer: { total: 380000, by_tier: { A: 1300 } } });
      case "lead_pool_counts": return { abortSignal: () => ok({ total: 10, by_tier: {}, under_9mo: 0, dnc_excluded: 0, resold_excluded: 0, in_bundle_excluded: 0, sample: [] }) };
      case "lead_pool_facets": return ok({ states: [{ k: "TX", n: 20000 }, { k: "KY", n: 1204 }], no_state: 0, campaigns: [] });
      case "lead_assignable_agents":
        return ok([
          { user_id: "u-danon", agent_id: "a-2", display_name: "Danon Turner", subagency: null, is_live: true },
          { user_id: "u-myles", agent_id: "a-1", display_name: "Myles Benavides", subagency: null, is_live: true },
          { user_id: "u-new", agent_id: "a-3", display_name: "Nia Newhire", subagency: null, is_live: true },
        ]);
      case "lead_drop_roster": return db.memory() ?? ok(db.rows);
      case "lead_drop_prefs_set": {
        // the save is kept, so the next read of the roster returns it
        db.rows = db.rows.map((row) => row.user_id === args?.p_user ? { ...row, states: args?.p_states, usual: args?.p_usual, saved: true } : row);
        return ok({ saved: true });
      }
      case "lead_pool_assign":
        return ok({ bundle_id: "00000000-0000-4000-8000-000000000001", items: Math.min(100, Number(args?.p_limit)), agent_user_id: args?.p_agent_user_id });
      default: return ok([]);
    }
  };
  return {
    supabase: {
      rpc,
      auth: {
        getSession: () => Promise.resolve({ data: { session: { expires_at: Math.floor(Date.now() / 1000) + 3600 } } }),
        refreshSession: () => Promise.resolve({ data: {}, error: null }),
      },
    },
  };
});

import LeadManager from "@/pages/LeadManager";

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={qc}><MemoryRouter initialEntries={["/dashboard/lead-manager"]}><LeadManager /></MemoryRouter></QueryClientProvider>);
}
const recent = () => screen.findByRole("group", { name: "Recently dropped to" });
async function tapRecent(name: RegExp) { fireEvent.click(within(await recent()).getByRole("button", { name })); }
const stateChips = (first: string) => screen.getByRole("group", { name: new RegExp(`^${first}.s states$`) });
const chip = (first: string, code: string) => within(stateChips(first)).getByRole("button", { name: new RegExp(`^${code}( |$)`) });
const pressed = (first: string) => within(stateChips(first)).getAllByRole("button", { pressed: true }).map((button) => button.textContent?.slice(0, 2));
const drop = () => fireEvent.click(screen.getByRole("button", { name: /^Drop up to/ }));
const lastDrop = async () => {
  await waitFor(() => expect(db.calls.some((call) => call.fn === "lead_pool_assign")).toBe(true));
  return [...db.calls].reverse().find((call) => call.fn === "lead_pool_assign")!.args;
};
const lastSave = async () => {
  await waitFor(() => expect(db.calls.some((call) => call.fn === "lead_drop_prefs_set")).toBe(true));
  return [...db.calls].reverse().find((call) => call.fn === "lead_drop_prefs_set")!.args;
};

describe("Lead Manager remembers each agent", () => {
  beforeAll(() => {
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    HTMLElement.prototype.scrollIntoView = vi.fn();
  });
  afterAll(() => { vi.unstubAllGlobals(); });
  beforeEach(() => { db.calls.length = 0; db.memory.mockReset(); db.rows = structuredClone(MEMORY); localStorage.clear(); });

  it("shows who was dropped to last, newest first, with the leads each one still holds", async () => {
    renderPage();
    const names = within(await recent()).getAllByRole("button").map((button) => button.textContent);
    expect(names).toEqual(["Myles Benavides1,027 left", "Danon Turner53 left"]);
  });

  it("fills in an agent's usual states the moment they are picked, and the drop sends them", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    expect(pressed("Myles")).toEqual(["KY", "SC", "IL"]);
    expect(chip("Myles", "HI")).toHaveAttribute("aria-pressed", "false");
    expect(chip("Myles", "KY")).toHaveTextContent("KY1.2K");
    expect(screen.getByTestId("agent-holding")).toHaveTextContent("Holding 1,027 not called yet of 1,175");
    expect(screen.getByTestId("agent-drop-brief")).toHaveTextContent("License file: HI, IL, KY, LA, OH, SC.");
    expect(screen.getByTestId("drop-line")).toHaveTextContent("Marketing · KY, SC, IL");
    expect(screen.getByTestId("drop-recipient")).toHaveTextContent("To Myles Benavides");
    drop();
    expect(await lastDrop()).toMatchObject({
      p_source: "marketing", p_agent_user_id: "u-myles", p_limit: 100,
      p_filters: { states: ["KY", "SC", "IL"], sort: "tier", exclude_dnc: true, exclude_resold: true },
    });
  });

  it("never carries one agent's states over to the next agent", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    await tapRecent(/Danon Turner/);
    expect(pressed("Danon")).toEqual(["CA", "TX"]);
    expect(screen.getByTestId("agent-drop-brief")).toHaveTextContent("License file: none on record.");
    // someone with nothing remembered: the last agent's states are cleared, not sent to them
    fireEvent.click(screen.getByRole("combobox", { name: "Danon Turner" }));
    fireEvent.click(await screen.findByRole("option", { name: "Nia Newhire" }));
    expect(pressed("Nia")).toEqual(["Al"]); // only "All states" is on
    drop();
    expect((await lastDrop()).p_filters).not.toHaveProperty("states");
  });

  it("keeps states picked by hand before any agent when the agent has nothing remembered", async () => {
    renderPage();
    await recent();
    fireEvent.click(screen.getByRole("combobox", { name: "States" }));
    fireEvent.click(await screen.findByRole("option", { name: /^TX/ }));
    fireEvent.click(screen.getByRole("combobox", { name: /Pick an agent/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Nia Newhire" }));
    drop();
    expect((await lastDrop()).p_filters).toMatchObject({ states: ["TX"] });
  });

  it("sends the same pack again in one tap: pool, tier, states and size", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    fireEvent.click(screen.getByRole("button", { name: "Send the same again: Dialer · Tier A · KY, SC, IL, 200 leads" }));
    expect(screen.getByTestId("drop-line")).toHaveTextContent("Dialer · Tier A · KY, SC, IL");
    expect(screen.getByRole("button", { name: "Drop up to 200 into Myles Benavides's portal" })).toBeEnabled();
    drop();
    expect(await lastDrop()).toMatchObject({
      p_source: "dialer", p_agent_user_id: "u-myles", p_limit: 200, p_filters: { tiers: ["A"], states: ["KY", "SC", "IL"], sort: "tier" },
    });
  });

  it("sends the other remembered pack with its own states and must-have", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    fireEvent.click(screen.getByRole("button", { name: "Send the same again: Marketing · Veteran · HI, 1,000 leads" }));
    drop();
    const sent = await lastDrop();
    expect(sent).toMatchObject({ p_source: "marketing", p_limit: 1000, p_filters: { states: ["HI"], require_flags: ["veteran"] } });
    expect(sent.p_filters).not.toHaveProperty("tiers");
  });

  it("puts the agent's usual states back when the pool is changed", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    fireEvent.click(screen.getByRole("button", { name: /^Dialer/ }));
    expect(pressed("Myles")).toEqual(["KY", "SC", "IL"]);
    drop();
    expect(await lastDrop()).toMatchObject({ p_source: "dialer", p_filters: { states: ["KY", "SC", "IL"] } });
  });

  it("adds a state to one pack with a tap and can make the new set the usual one", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    expect(screen.queryByRole("button", { name: /usual/ })).toBeNull();
    fireEvent.click(chip("Myles", "HI"));
    expect(pressed("Myles")).toEqual(["KY", "SC", "IL", "HI"]);
    fireEvent.click(screen.getByRole("button", { name: "Make these Myles’s usual states" }));
    expect(await lastSave()).toEqual({ p_user: "u-myles", p_states: ["KY", "SC", "IL", "HI"], p_usual: ["KY", "SC", "IL", "HI"] });
    // the saved list is what the page shows from then on, with Hawaii starred as usual
    await waitFor(() => expect(db.calls.filter((call) => call.fn === "lead_drop_roster")).toHaveLength(2));
    expect(await screen.findByText(/This list is saved\./)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /usual/ })).toBeNull();
  });

  it("adds a state that was never on their list from the full list, without typing", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    fireEvent.click(screen.getByRole("button", { name: "Add a state for Myles" }));
    fireEvent.click(await screen.findByRole("option", { name: /^Texas/ }));
    expect(pressed("Myles")).toEqual(["KY", "SC", "IL", "TX"]);
    fireEvent.click(screen.getByRole("button", { name: "Make these Myles’s usual states" }));
    expect(await lastSave()).toEqual({ p_user: "u-myles", p_states: ["KY", "SC", "IL", "HI", "TX"], p_usual: ["KY", "SC", "IL", "TX"] });
  });

  it("sends every state with one tap on All states, and can make that the usual", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    fireEvent.click(within(stateChips("Myles")).getByRole("button", { name: "All states" }));
    expect(pressed("Myles")).toEqual(["Al"]);
    fireEvent.click(screen.getByRole("button", { name: "Make all states Myles’s usual" }));
    expect(await lastSave()).toEqual({ p_user: "u-myles", p_states: ["KY", "SC", "IL", "HI"], p_usual: [] });
  });

  it("takes a state off an agent's list", async () => {
    renderPage();
    await tapRecent(/Myles Benavides/);
    fireEvent.click(screen.getByRole("button", { name: "Edit list" }));
    fireEvent.click(screen.getByRole("button", { name: "Take Hawaii off Myles’s list" }));
    fireEvent.click(screen.getByRole("button", { name: "Save list" }));
    expect(await lastSave()).toEqual({ p_user: "u-myles", p_states: ["KY", "SC", "IL"], p_usual: ["KY", "SC", "IL"] });
  });

  it("sets the pack size with a tap", async () => {
    renderPage();
    await tapRecent(/Danon Turner/);
    fireEvent.click(within(screen.getByRole("group", { name: "Pack size choices" })).getByRole("button", { name: "1,000" }));
    expect(screen.getByRole("button", { name: "Drop up to 1,000 into Danon Turner's portal" })).toBeEnabled();
    expect(screen.getByLabelText("Pack size")).toHaveValue(1000);
  });

  it("finds an agent by a state they take", async () => {
    renderPage();
    await recent();
    fireEvent.click(screen.getByRole("combobox", { name: /Pick an agent/ }));
    fireEvent.change(screen.getByPlaceholderText("Search all agents…"), { target: { value: "KY" } });
    await waitFor(() => expect(within(screen.getByRole("listbox")).getAllByRole("option").map((option) => option.textContent)).toEqual(["Myles BenavidesKY, SC, IL"]));
  });

  it("still drops by hand when the memory cannot be read, and says so", async () => {
    db.memory.mockReturnValue(Promise.resolve({ data: null, error: { message: "permission denied", code: "42501" } }));
    renderPage();
    fireEvent.click(await screen.findByRole("combobox", { name: /Pick an agent/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Myles Benavides" }));
    expect(await screen.findByText(/Couldn’t load what Myles usually gets/, undefined, { timeout: 4000 })).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Recently dropped to" })).toBeNull();
    drop();
    const sent = await lastDrop();
    expect(sent).toMatchObject({ p_agent_user_id: "u-myles" });
    expect(sent.p_filters).not.toHaveProperty("states");
  });

  it("reads the memory again on Try again and fills in the agent already picked", async () => {
    db.memory.mockReturnValue(Promise.resolve({ data: null, error: { message: "timeout", code: "57014" } }));
    renderPage();
    fireEvent.click(await screen.findByRole("combobox", { name: /Pick an agent/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Myles Benavides" }));
    const retry = await screen.findByRole("button", { name: "Try again" }, { timeout: 4000 });
    db.memory.mockReturnValue(undefined);
    fireEvent.click(retry);
    await waitFor(() => expect(pressed("Myles")).toEqual(["KY", "SC", "IL"]));
    expect(await recent()).toBeInTheDocument();
  });

  it("fills the states in when an agent is picked before the memory has loaded", async () => {
    let release: (value: unknown) => void = () => undefined;
    db.memory.mockReturnValue(new Promise((resolve) => { release = resolve; }));
    renderPage();
    fireEvent.click(await screen.findByRole("combobox", { name: /Pick an agent/ }));
    fireEvent.click(await screen.findByRole("option", { name: "Myles Benavides" }));
    expect(screen.getByText(/Loading what Myles usually gets/)).toBeInTheDocument();
    release({ data: db.rows, error: null });
    await waitFor(() => expect(pressed("Myles")).toEqual(["KY", "SC", "IL"]));
  });
});
