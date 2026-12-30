import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, fireEvent, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
const auth = { isAdmin: true };
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AccessSwitchboard, accessPeople, type AccessRow } from "@/components/leads/AccessSwitchboard";
import type { GalaxySeat } from "@/components/leads/galaxySeats";

const row = (o: Partial<AccessRow>): AccessRow => ({ uid: null, kind: null, name: "x", user_id: null, allowed: null, note: null, leads_paused: false, live_leads: 0, last_call_at: null, ...o });
const seat = (o: Partial<GalaxySeat>): GalaxySeat => ({ user_id: "u", login: "x", name: "x", on: true, can_switch: true, inactive: false, states: 1, on_call: false, leads_paused: false, live_leads: 0, ...o });

// Giovannie and Zach still read "allowed" on the closed ReadyMode; only Giovannie's real seat is on.
const BOARD = [
  row({ uid: 132, kind: "Agent", name: "Giovannie Scott-Ortiz", user_id: "u-gio", allowed: true }),
  row({ uid: 134, kind: "Agent", name: "Zach", user_id: "u-zach", allowed: true }),
  row({ uid: 50, kind: "Agent", name: "Wendell", user_id: "u-wen", allowed: false, note: "Off with leads", leads_paused: true }),
  row({ uid: 10, kind: "Admin", name: "Manager", allowed: true }),
  row({ name: "Charles", user_id: "u-cha", live_leads: 25 }),
];
const SEATS = [
  seat({ user_id: "u-gio", login: "gscottortiz", name: "Giovannie Scott-Ortiz", states: 2 }),
  seat({ user_id: "u-zach", login: "zach", name: "Zach", on: false }),
  seat({ user_id: "u-wen", login: "wendell", name: "Wendell", on: false, leads_paused: true }),
  seat({ user_id: "u-dan", login: "dturner", name: "Danon Turner", states: 0 }),
  seat({ user_id: "u-xav", login: "xwatts", name: "Xaviar Watts", on: false, inactive: true, leads_paused: true }),
  seat({ user_id: "u-call", login: "oncall", name: "On Call", on_call: true }),
  seat({ user_id: "u-sam", login: "sjames", name: "Sam", can_switch: false }),
];
const answer = (o: Record<string, unknown>) => (fn: string) => Promise.resolve({ data: fn in o ? o[fn] : {}, error: null });
const LIVE = { dialer_access_board: BOARD, galaxy_seat_board: SEATS, dialer_inactive_board: [] };
const show = (ui: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>,
);
const called = () => rpc.mock.calls.map(([fn]) => fn);

beforeEach(() => {
  auth.isAdmin = true;
  rpc.mockReset();
  rpc.mockImplementation(answer(LIVE));
});

describe("AccessSwitchboard", () => {
  it("counts who is on by their real dialer seat, not by a login on the closed dialer", async () => {
    show(<AccessSwitchboard />);
    const on = await screen.findByRole("region", { name: "On the dialer" });
    expect(within(on).getAllByTestId("access-row")).toHaveLength(4); // Giovannie, Danon, On Call, Sam
    const off = screen.getByRole("region", { name: "Dialer off" });
    expect(within(off).getByText("Zach")).toBeInTheDocument();
    expect(screen.getByTestId("access-show-on")).toHaveTextContent("On 4");
    expect(screen.getByTestId("access-show-off")).toHaveTextContent("Off 3");
    expect(within(screen.getByRole("region", { name: "Holding leads, no dialer seat" })).getByText("Charles")).toBeInTheDocument();
    expect(screen.queryByText("Manager")).toBeNull(); // a login with no Galaxy account has nothing to switch
  });

  it("has no control left that only the closed dialer could carry out", async () => {
    const { container } = show(<AccessSwitchboard />);
    await screen.findByText("Zach");
    for (const id of ["dialer-switch", "test-login", "create-dialer-login"]) expect(screen.queryByTestId(id)).toBeNull();
    expect(container.textContent).not.toMatch(/ReadyMode/i);
  });

  it("the Dialer switch moves the Galaxy seat", async () => {
    show(<AccessSwitchboard />);
    fireEvent.click(await screen.findByLabelText("Dialer seat for Zach"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("galaxy_owner_dialer_seat", { p_user_id: "u-zach", p_on: true }));
    expect(called()).not.toContain("dialer_access_set");
    expect(screen.getByLabelText("Dialer seat for Sam")).toBeDisabled();
  });

  it("shows the leads as hidden after the dialer page's switch turned the person off, as soon as the owner comes back", async () => {
    show(<AccessSwitchboard />);
    expect(await screen.findByLabelText("Leads for Danon Turner")).toBeChecked();
    // The dialer page moved both in one call.
    rpc.mockImplementation(answer({ ...LIVE, galaxy_seat_board: SEATS.map((s) => (s.user_id === "u-dan" ? { ...s, on: false, leads_paused: true } : s)) }));
    act(() => { focusManager.setFocused(false); focusManager.setFocused(true); });
    await waitFor(() => expect(screen.getByLabelText("Leads for Danon Turner")).not.toBeChecked());
    expect(screen.getByLabelText("Dialer seat for Danon Turner")).not.toBeChecked();
    act(() => focusManager.setFocused(undefined));
  });

  it("switching leads off pauses that person's leads", async () => {
    show(<AccessSwitchboard />);
    fireEvent.click(await screen.findByLabelText("Leads for Charles"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("lead_view_pause_set", { p_user: "u-cha", p_on: true }));
  });

  it("Inactive still tells the team for someone on the old dialer, even when their seat is already off", async () => {
    show(<AccessSwitchboard />);
    await screen.findByText("Zach");
    expect(screen.getAllByTestId("mark-inactive")).toHaveLength(2); // Giovannie and Zach
    fireEvent.click(screen.getByLabelText("Turn Zach off for inactivity"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("dialer_access_inactive", { p_uid: 134 }));
  });

  it("Inactive on a seat-only person closes the seat; Back on reopens it", async () => {
    show(<AccessSwitchboard />);
    fireEvent.click(await screen.findByLabelText("Turn Danon Turner off for inactivity"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("galaxy_seat_inactive", { p_user_id: "u-dan", p_inactive: true }));
    expect(screen.getByTestId("galaxy-inactive-line")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("Bring Xaviar Watts's dialer seat back on")).toBeEnabled());
    fireEvent.click(screen.getByLabelText("Bring Xaviar Watts's dialer seat back on"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("galaxy_seat_inactive", { p_user_id: "u-xav", p_inactive: false }));
  });

  it("never offers Inactive to someone on a live call", async () => {
    show(<AccessSwitchboard />);
    expect(await screen.findByLabelText("Turn On Call off for inactivity")).toBeDisabled();
    expect(screen.getByText(/on a call now/)).toBeInTheDocument();
  });

  it("someone marked inactive says whether the team was told, and comes back with one tap", async () => {
    const since = new Date(Date.now() - 2 * 60_000).toISOString();
    rpc.mockImplementation(answer({
      dialer_access_board: [
        row({ uid: 132, kind: "Agent", name: "Giovannie Scott-Ortiz", user_id: "u-gio", allowed: false, note: "Off for inactivity", leads_paused: true }),
        row({ uid: 134, kind: "Agent", name: "Zach", user_id: "u-zach", allowed: false, note: "Off for inactivity", leads_paused: true }),
        row({ uid: 50, kind: "Agent", name: "Wendell", user_id: "u-wen", allowed: false, note: "Off for inactivity" }),
      ],
      dialer_inactive_board: [
        { uid: 132, since, leads_hidden: true, slack: true, discord: true },
        { uid: 134, since, leads_hidden: true, slack: false, discord: false },
        { uid: 50, since, leads_hidden: true, slack: true, discord: true },
      ],
      galaxy_seat_board: [
        seat({ user_id: "u-gio", name: "Giovannie Scott-Ortiz", on: false }),
        seat({ user_id: "u-zach", name: "Zach", on: false }),
        seat({ user_id: "u-wen", name: "Wendell", on: true }), // switched back on by hand since
      ],
    }));
    show(<AccessSwitchboard />);
    const lines = (await screen.findAllByTestId("inactive-line")).map((l) => l.textContent ?? "");
    expect(lines).toHaveLength(2);
    expect(lines.filter((l) => /^Turned off for inactivity .*Slack and Discord were told\.$/.test(l))).toHaveLength(1);
    expect(lines.join(" ")).toMatch(/Slack and Discord are told in about a minute/);
    expect(screen.queryByLabelText("Bring Wendell back on")).toBeNull();
    fireEvent.click(screen.getByLabelText("Bring Giovannie Scott-Ortiz back on"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("dialer_access_active", { p_uid: 132 }));
  });

  it("the Off tile shows only people whose seat is off", async () => {
    show(<AccessSwitchboard initialFilter="on" />);
    expect(await screen.findByText("Giovannie Scott-Ortiz")).toBeInTheDocument();
    expect(screen.queryByText("Zach")).toBeNull();
    fireEvent.click(screen.getByTestId("access-show-off"));
    expect(screen.queryByText("Giovannie Scott-Ortiz")).toBeNull();
    expect(screen.getByText("Zach")).toBeInTheDocument();
  });

  it("says the switches did not load instead of showing everyone with no seat", async () => {
    rpc.mockImplementation((fn: string) => Promise.resolve(fn === "galaxy_seat_board" ? { data: null, error: { message: "timeout" } } : { data: BOARD, error: null }));
    show(<AccessSwitchboard />);
    expect(await screen.findByTestId("access-load-failed")).toBeInTheDocument();
    rpc.mockImplementation(answer(LIVE));
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Zach")).toBeInTheDocument();
  });

  it("shows nothing to switch when the database says owner only", async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: "Owner only." } }));
    show(<AccessSwitchboard />);
    expect(await screen.findByTestId("access-owner-only")).toBeInTheDocument();
    expect(screen.queryByTestId("galaxy-switch")).toBeNull();
  });

  it("does not ask the database at all for someone who is not an admin", () => {
    auth.isAdmin = false;
    show(<AccessSwitchboard />);
    expect(screen.getByTestId("access-owner-only")).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe("accessPeople", () => {
  it("gives a person with two old logins one row, speaking for the one that can be marked Inactive", () => {
    const two = [
      row({ uid: 1, kind: "Agent", name: "Two", user_id: "u-two", allowed: false, note: "Off with leads" }),
      row({ uid: 2, kind: "Agent", name: "Two", user_id: "u-two", allowed: true }),
      row({ uid: 3, kind: "Agent", name: "Two", user_id: "u-two", allowed: false, note: "Off for inactivity" }),
    ];
    expect(accessPeople(two, [seat({ user_id: "u-two" })]).map((r) => r.uid)).toEqual([2]);
    expect(accessPeople([two[0], two[2]], [seat({ user_id: "u-two" })]).map((r) => r.uid)).toEqual([3]);
  });
  it("leaves out someone with no seat, no leads and nothing hidden", () => {
    expect(accessPeople([row({ uid: 4, kind: "Agent", name: "Gone", user_id: "u-gone", allowed: true })], [])).toEqual([]);
  });
});
