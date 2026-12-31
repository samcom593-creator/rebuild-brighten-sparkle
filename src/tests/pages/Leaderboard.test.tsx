/**
 * Leaderboard page (src/pages/Leaderboard.tsx, OVERHAUL-leaderboards 2026-10-29).
 *
 * Pinned: no lead spend anywhere; the $5,000 rule is on the board; only the rows the server
 * ranks are ranked, and a viewer under the bar sees their own distance to it instead; a
 * teammate's row has a Cheer button that sets the cheer on the server, says Cheered and pops
 * once from the button, and a second tap takes it back; your own row and a departed agent's
 * row have no button; the income estimate shows only where the server sent it; a failed read
 * is an error with Retry, never an empty board; the team board is closed to logins that are
 * not active agents; Recruiting and Referrals are for leaders only; the window lives in the URL
 * and is what the page asks the server for; the retired tabs (Top Producing Leg, Activity,
 * Custom) are gone.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Json = Record<string, unknown>;

const db = vi.hoisted(() => ({
  board: null as null | Record<string, unknown>,
  boardError: null as null | { message: string },
  cheerError: null as null | { message: string },
  calls: [] as Array<{ fn: string; args: Record<string, unknown> }>,
  cheers: new Map<string, { cheers: number; mine: boolean }>(),
  apps: [] as Array<Record<string, unknown>>,
  agencies: [] as Array<Record<string, unknown>>,
}));
const auth = vi.hoisted(() => ({ effectiveMode: "agent" as string }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args: Record<string, unknown> = {}) => {
      db.calls.push({ fn, args });
      if (fn === "leaderboard_team_board") {
        return Promise.resolve(db.boardError ? { data: null, error: db.boardError } : { data: db.board, error: null });
      }
      if (fn === "leaderboard_set_cheer") {
        if (db.cheerError) return Promise.resolve({ data: null, error: db.cheerError });
        const key = String(args.p_agent_key);
        const prev = db.cheers.get(key) ?? { cheers: 0, mine: false };
        const mine = args.p_cheer === true;
        const cheers = prev.cheers + (mine && !prev.mine ? 1 : !mine && prev.mine ? -1 : 0);
        db.cheers.set(key, { cheers, mine });
        return Promise.resolve({ data: { agent_key: key, month_start: "2026-10-01", cheers, cheered_by_me: mine }, error: null });
      }
      if (fn === "leaderboard_agency_growth") return Promise.resolve({ data: db.agencies, error: null });
      if (fn === "get_leaderboard_profiles") return Promise.resolve({ data: [], error: null });
      return Promise.resolve({ data: null, error: null });
    },
    from: (table: string) => {
      const data = table === "applications" ? db.apps
        : table === "agents" ? [{ id: "sam-id", user_id: null, display_name: "Sam Owner" }]
        : table === "v_agent_canonical_map" ? [{ agent_id: "sam-id", canonical_agent_id: "sam-id" }]
        : [];
      const q: Record<string, unknown> = {};
      for (const k of ["select", "gte", "lt", "is", "not", "in", "eq", "or", "order"]) q[k] = () => q;
      q.then = (resolve: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(resolve);
      return q;
    },
    channel: () => { const c = { on: () => c, subscribe: () => c }; return c; },
    removeChannel: () => {},
  },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "me" }, effectiveMode: auth.effectiveMode }) }));
// The burst and the sounds are spied, never run: jsdom has no canvas and no audio.
vi.mock("@/lib/celebrate", () => ({ celebrate: vi.fn(() => Promise.resolve()), prefersReducedMotion: () => true }));
vi.mock("@/hooks/useSoundEffects", () => ({ playSoundEffect: vi.fn(), useSoundEffects: () => ({ playSound: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import Leaderboard from "@/pages/Leaderboard";
import { celebrate } from "@/lib/celebrate";
import { toast } from "sonner";

function boardRow(over: Json & { rank: number; agent_key: string; name: string; ap: number }): Json {
  return {
    agent_id: over.agent_key, avatar_url: null, deals: 4, month_ap: over.ap, est_earnings: null, readable: false,
    first_policy_date: "2026-08-23", agency: "APEX Financial", departed: false, is_viewer: false,
    cheers: 0, cheered_by_me: false, cheer_names: [], ...over,
  };
}

const JONTAY = "95759777-1432-4210-8e9b-f174d79685a2";
const EDWIN = "b541becd-0c94-49f6-8186-316a2caa9d07";
const MEJA = "f9bbec20-366e-41e6-a912-c0e309be8702";
const KJ = "431dff0d-7c82-4134-a85e-457e5226fc7f";

function payload(over: Json = {}): Record<string, unknown> {
  return {
    access: "team", full_reader: false, as_of: "2026-10-29T18:00:00Z",
    window_start: "2026-10-01", window_end: "2026-10-30", month_start: "2026-10-01", month_end: "2026-11-01", minimum: 5000,
    rows: [
      boardRow({ rank: 1, agent_key: JONTAY, name: "Jontay Taylor", ap: 41307.32, deals: 24, cheers: 2, cheer_names: ["Tyler Krejcha", "Cari Mullen"] }),
      boardRow({ rank: 2, agent_key: EDWIN, name: "Edwin Ac-lumor", ap: 38302, deals: 23 }),
      boardRow({ rank: 3, agent_key: MEJA, name: "Meja L Maka", ap: 10205.04, deals: 7, is_viewer: true, readable: true, est_earnings: 6123.02, cheers: 1, cheer_names: ["Edwin Ac-lumor"] }),
      boardRow({ rank: 4, agent_key: KJ, name: "KJ Vaughns", ap: 7000, departed: true }),
    ],
    me: { month_ap: 10205.04, month_deals: 7, ap: 10205.04, deals: 7, est_earnings: 6123.02 },
    below_bar_ap: null, agency_gap: [],
    ...over,
  };
}

function LocationProbe() {
  const { search } = useLocation();
  return <output data-testid="search">{search}</output>;
}

function renderPage(path = "/dashboard/leaderboard") {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Leaderboard />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

// The podium above the ranks is also a list; the ranks themselves are the standing list.
const list = () =>
  screen.getAllByRole("list").find((el) => el.classList.contains("standing-list")) ??
  screen.getByRole("list");
const rowOf = (name: string) => within(list()).getByText(name).closest("li") as HTMLElement;

const viewport = { phone: false };
const realMatchMedia = window.matchMedia;

beforeEach(() => {
  viewport.phone = false;
  window.matchMedia = ((query: string) => ({ matches: viewport.phone && query.includes("max-width"), media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-10-29T18:00:00Z"));
  db.board = payload();
  db.boardError = null;
  db.cheerError = null;
  db.calls = [];
  db.cheers = new Map([[JONTAY, { cheers: 2, mine: false }]]);
  db.apps = [];
  db.agencies = [];
  auth.effectiveMode = "agent";
  vi.mocked(celebrate).mockClear();
  vi.mocked(toast.error).mockClear();
});
afterEach(() => {
  vi.useRealTimers();
  window.matchMedia = realMatchMedia;
});

describe("Leaderboard", () => {
  it("keeps a screen of room while the board loads, so the referral card is not pushed down in view, and asks for pending posts beside it", async () => {
    renderPage();
    const loading = screen.getByText("Loading the leaderboard").closest("[role=status]");
    expect(loading).toHaveClass("min-h-screen");
    expect(db.calls.map((c) => c.fn)).toEqual(expect.arrayContaining(["leaderboard_team_board", "leaderboard_owner_reported_pending_deals"]));
    await screen.findByText("Know someone we can help?");
    await waitFor(() => expect(screen.queryByText("Loading the leaderboard")).toBeNull());
    expect(document.querySelector(".competition-screen > .min-h-screen")).toBeNull();
  });

  it("on a phone the controls are one row of selects above the ranks, on a desktop the segmented switch is before them", async () => {
    const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    const first = renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(before(screen.getByRole("radiogroup", { name: "Time window" }), list())).toBe(true);
    first.unmount();
    viewport.phone = true;
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(screen.queryByRole("radiogroup", { name: "Time window" })).toBeNull();
    const windowSelect = screen.getByRole("combobox", { name: "Time window" });
    expect(before(windowSelect, list())).toBe(true);
    expect(screen.queryByRole("tablist", { name: "Board" })).toBeNull();
    Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  });

  it("states the $5,000 rule on the board and shows no lead spend anywhere", async () => {
    renderPage();
    expect((await screen.findAllByText("Jontay Taylor")).length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "Wins & Awards" })).toHaveAttribute("href", "/dashboard/awards");
    expect(screen.getByRole("link", { name: "Hall of Fame" })).toHaveAttribute("href", "/dashboard/hall-of-fame");
    expect(screen.getByText(/Monthly ranking minimum · \$5,000/)).toBeInTheDocument();
    expect(screen.getByText(/Only agents with \$5,000 or more in sales in October qualify for ranking\. Rankings use sales in the selected dates\./)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/lead spend|after leads/i);
  });

  it("shows sub-threshold producers, both new-seller badges, and the no-sale roster", async () => {
    db.board = payload({
      minimum: 0,
      rows: [
        boardRow({ rank: 1, agent_key: JONTAY, name: "Jordan Producer", ap: 300, first_policy_date: "2026-10-29" }),
        boardRow({ rank: 2, agent_key: EDWIN, name: "Alex Producer", ap: 250, first_policy_date: "2026-10-24" }),
      ],
      roster_without_sales: [{ agent_id: MEJA, name: "Morgan Agent", readable: false }],
    });
    renderPage();
    expect((await screen.findAllByText("Jordan Producer")).length).toBeGreaterThan(0);
    expect(screen.queryByText(/Monthly ranking minimum/)).not.toBeInTheDocument();
    expect(screen.getByText("First day")).toBeInTheDocument();
    expect(screen.getByText("First week")).toBeInTheDocument();
    fireEvent.click(screen.getByText(/Active roster · 1 without sales/));
    expect(screen.getByText("Morgan Agent")).toBeVisible();
  });

  it("ranks the producers without showing a second team dollar amount", async () => {
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(within(list()).getAllByRole("listitem")).toHaveLength(4);
    const standing = screen.getByRole("region", { name: /Your standing in October/ });
    // 41,307.32 + 38,302 + 10,205.04 + 7,000
    expect(within(standing).queryByText("$96,814")).not.toBeInTheDocument();
    expect(within(standing).getByText("Ranked producers")).toBeInTheDocument();
    expect(within(standing).getByText("#3")).toBeInTheDocument();
    expect(within(standing).getByText("of 4 agents on the board")).toBeInTheDocument();
    // Gap to #2: 38,302 - 10,205.04
    expect(within(standing).getByText("Gap to #2")).toBeInTheDocument();
    expect(within(standing).getByText("$28,097")).toBeInTheDocument();
  });

  it("does not rank a viewer under the bar, and tells them how far they have to go", async () => {
    db.board = payload({
      rows: (payload().rows as Json[]).map((r) => ({ ...r, is_viewer: false, readable: false, est_earnings: null })),
      me: { month_ap: 1411, month_deals: 1, ap: 1411, deals: 1, est_earnings: 846.6 },
    });
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(screen.queryByText("You")).not.toBeInTheDocument();
    const standing = screen.getByRole("region", { name: /Your standing in October/ });
    expect(within(standing).getByText("Not on the board yet")).toBeInTheDocument();
    expect(within(standing).getByText("To make the board")).toBeInTheDocument();
    expect(within(standing).getByText("$3,589")).toBeInTheDocument();
    expect(within(standing).getByText("$1,411")).toBeInTheDocument();
  });

  it("cheers a teammate on the server, says Cheered, pops once, and a second tap takes it back", async () => {
    renderPage();
    const button = await screen.findByRole("button", { name: "Cheer Edwin Ac-lumor" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    await waitFor(() => expect(within(rowOf("Edwin Ac-lumor")).getByRole("button", { name: "Cheered Edwin Ac-lumor" })).toHaveAttribute("aria-pressed", "true"));
    expect(db.calls.filter((c) => c.fn === "leaderboard_set_cheer")).toEqual([
      { fn: "leaderboard_set_cheer", args: { p_agent_key: EDWIN, p_month: "2026-10-01", p_cheer: true } },
    ]);
    expect(celebrate).toHaveBeenCalledTimes(1);
    expect(vi.mocked(celebrate).mock.calls[0][0]).toBe("save");
    expect(within(rowOf("Edwin Ac-lumor")).getByText("You cheered")).toBeInTheDocument();

    fireEvent.click(within(rowOf("Edwin Ac-lumor")).getByRole("button", { name: "Cheered Edwin Ac-lumor" }));
    await waitFor(() => expect(within(rowOf("Edwin Ac-lumor")).getByRole("button", { name: "Cheer Edwin Ac-lumor" })).toHaveAttribute("aria-pressed", "false"));
    expect(db.calls.filter((c) => c.fn === "leaderboard_set_cheer").at(-1)?.args).toEqual({ p_agent_key: EDWIN, p_month: "2026-10-01", p_cheer: false });
    expect(celebrate).toHaveBeenCalledTimes(1);
    expect(within(rowOf("Edwin Ac-lumor")).queryByText(/cheered/)).not.toBeInTheDocument();
  });

  it("shows who cheered to the whole team, with no button on your own row or a departed agent's", async () => {
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(within(rowOf("Jontay Taylor")).getByText("Tyler Krejcha and Cari Mullen cheered")).toBeInTheDocument();
    const mine = rowOf("Meja L Maka");
    expect(within(mine).getByText("You")).toBeInTheDocument();
    expect(within(mine).getByText("Edwin Ac-lumor cheered")).toBeInTheDocument();
    expect(within(mine).queryByRole("button")).not.toBeInTheDocument();
    const departed = rowOf("KJ Vaughns");
    expect(within(departed).getByText("Left the team")).toBeInTheDocument();
    expect(within(departed).queryByRole("button")).not.toBeInTheDocument();
  });

  // Sam 2026-12-17: "They should not be able to see estimated income." Even if an old payload still carries it.
  it.each([["flat_80", false], ["contract", true]])("never shows estimated income (%s)", async (basis, full) => {
    const old = payload();
    db.board = { ...old, income_basis: basis, full_reader: full, rows: (old.rows as Json[]).map((r) => ({ ...r, est_earnings: 8164.03 })) };
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(document.body.textContent).not.toMatch(/est(imated|\.)? income|8,164/i);
  });

  it("says a failed cheer failed, with no burst", async () => {
    db.cheerError = { message: "Only agents on the board can be cheered" };
    renderPage();
    fireEvent.click(await screen.findByRole("button", { name: "Cheer Edwin Ac-lumor" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(expect.stringContaining("Only agents on the board can be cheered")));
    expect(celebrate).not.toHaveBeenCalled();
    expect(within(rowOf("Edwin Ac-lumor")).getByRole("button", { name: "Cheer Edwin Ac-lumor" })).toHaveAttribute("aria-pressed", "false");
  });

  it("fires no confetti and plays no fanfare when the board loads", async () => {
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(screen.getByRole("region", { name: /top three/i })).toBeInTheDocument();
    // The old champion reveal fired after a 650ms timer (0ms under reduced motion), once per leader per session.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(celebrate).not.toHaveBeenCalled();
    expect(Object.keys(window.sessionStorage).filter((key) => key.startsWith("galaxy-champion:"))).toEqual([]);
  });

  it("shows a failed read as an error with Retry, never as an empty board", async () => {
    db.boardError = { message: "statement timeout" };
    renderPage();
    expect(await screen.findByRole("alert")).toHaveTextContent(/statement timeout/);
    expect(screen.getByRole("button", { name: /Retry/ })).toBeInTheDocument();
    expect(screen.queryByText(/Nobody has reached/)).not.toBeInTheDocument();
  });

  it("says an empty month is filling up, not broken", async () => {
    db.board = payload({ rows: [], me: { month_ap: 0, month_deals: 0, ap: 0, deals: 0, est_earnings: 0 } });
    renderPage();
    expect(await screen.findByText("Nobody has reached $5,000 in October yet")).toBeInTheDocument();
  });

  it("keeps the team board for active agents", async () => {
    db.board = payload({ access: "none", rows: [], me: null });
    renderPage();
    expect(await screen.findByText("The team board is for active agents")).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });

  it("gives full readers what is not on the board, labelled, never ranked", async () => {
    db.board = payload({ full_reader: true, below_bar_ap: 1411, agency_gap: [{ agency: "Vantage Financial", deals: 6, ap: 7571.28 }] });
    renderPage();
    expect(await screen.findByText("Not on the board: $1,411 in October from agents under $5,000.")).toBeInTheDocument();
    expect(screen.getByText(/Vantage Financial: \$7,571 from 6 deals the agency reported that is not matched to a seller yet\. Not ranked\./)).toBeInTheDocument();
  });

  it("asks the server for the window picked, and keeps it in the URL", async () => {
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(db.calls.find((c) => c.fn === "leaderboard_team_board")?.args).toEqual({ p_start: "2026-10-01", p_end: "2026-10-30" });
    fireEvent.click(screen.getByRole("radio", { name: "Today" }));
    await waitFor(() => expect(db.calls.filter((c) => c.fn === "leaderboard_team_board").at(-1)?.args).toEqual({ p_start: "2026-10-29", p_end: "2026-10-30" }));
    expect(screen.getByTestId("search")).toHaveTextContent("?window=today");
    expect(screen.getByRole("radio", { name: "Today" })).toHaveAttribute("aria-checked", "true");
  });

  it("moves the window with the arrow keys, with one tab stop on the picked window", async () => {
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    const month = screen.getByRole("radio", { name: "This month" });
    expect(month).toHaveAttribute("tabindex", "0");
    expect(screen.getByRole("radio", { name: "Today" })).toHaveAttribute("tabindex", "-1");
    fireEvent.keyDown(month, { key: "ArrowLeft" });
    await waitFor(() => expect(screen.getByRole("radio", { name: "This week" })).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByRole("radio", { name: "This week" })).toHaveFocus();
    expect(screen.getByTestId("search")).toHaveTextContent("?window=week");
    expect(screen.getByRole("link", { name: "Weekly awards" })).toHaveAttribute("href", "/dashboard/awards?period=weekly");
    fireEvent.keyDown(screen.getByRole("radio", { name: "This week" }), { key: "ArrowRight" });
    await waitFor(() => expect(screen.getByRole("radio", { name: "This month" })).toHaveAttribute("aria-checked", "true"));
    expect(screen.getByTestId("search")).toHaveTextContent(/^$/);
  });

  it("opens last month from the URL", async () => {
    renderPage("/dashboard/leaderboard?window=last_month");
    await screen.findAllByText("Jontay Taylor");
    expect(db.calls.find((c) => c.fn === "leaderboard_team_board")?.args).toEqual({ p_start: "2026-09-01", p_end: "2026-10-01" });
  });

  it("drops the retired views", async () => {
    renderPage();
    await screen.findAllByText("Jontay Taylor");
    expect(screen.queryByText(/Top Producing Leg/)).not.toBeInTheDocument();
    expect(screen.queryByText("Activity")).not.toBeInTheDocument();
    // "Custom" was retired, then deliberately restored by 4267d4ac (custom date range).
  });

  it("gives agents the sales board only, even when the URL asks for another", async () => {
    renderPage("/dashboard/leaderboard?board=recruiting");
    expect((await screen.findAllByText("Jontay Taylor")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("tab", { name: "Reps" })).not.toBeInTheDocument();
    expect(db.calls.some((c) => c.fn === "leaderboard_team_board")).toBe(true);
  });

  it("gives leaders the Recruiting and Referrals boards", async () => {
    auth.effectiveMode = "manager";
    db.apps = [{ referral_recruiter_id: "sam-id", status: "interview", license_status: "unlicensed", contracted_at: "2026-10-10" }];
    renderPage("/dashboard/leaderboard?board=recruiting");
    expect(await screen.findByText("Sam Owner")).toBeInTheDocument();
    expect(screen.getByText("1 contracted ·")).toBeInTheDocument();
    expect(screen.getByText("1 moving forward")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Reps" })).toHaveAttribute("data-state", "active");
    expect(screen.getByRole("tab", { name: "Recruiting referrals" })).toBeInTheDocument();
  });

  it("on a phone leaders pick the board from a select above the ranks", async () => {
    auth.effectiveMode = "manager";
    db.apps = [{ referral_recruiter_id: "sam-id", status: "interview", license_status: "unlicensed", contracted_at: "2026-10-10" }];
    viewport.phone = true;
    const width = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
    try {
      renderPage("/dashboard/leaderboard?board=recruiting");
      expect(await screen.findByText("Sam Owner")).toBeInTheDocument();
      const boardSelect = screen.getByRole("combobox", { name: "Board" });
      expect(boardSelect).toHaveValue("recruiting");
      expect(Boolean(boardSelect.compareDocumentPosition(list()) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
      expect(screen.queryByRole("tab", { name: "Reps" })).toBeNull();
    } finally {
      Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
    }
  });

  it("shows ranked agency growth using recorded hires, downlines and client referrals", async () => {
    auth.effectiveMode = "admin";
    db.agencies = [{
      agency_id: EDWIN, agency_name: "Example agency", rank: 1, prior_rank: 3,
      recruits: 12, direct_count: 8, indirect_count: 4, hires: 3, direct_hires: 2, referrals: 6,
    }];
    renderPage("/dashboard/leaderboard?board=agency");
    const board = await screen.findByRole("region", { name: "Agency rankings" });
    expect(within(board).getByText("Example agency")).toBeInTheDocument();
    expect(within(board).getByLabelText("Up 2 places from the prior period")).toBeInTheDocument();
    expect(within(board).getByText("2 direct · 1 indirect")).toBeInTheDocument();
    expect(within(board).getByText("Client referrals").parentElement).toHaveTextContent("6");
    expect(screen.getByRole("link", { name: "Submit a referral" })).toHaveAttribute("href", "/dashboard/referrals/new");
  });
});
