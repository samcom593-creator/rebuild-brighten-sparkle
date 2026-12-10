import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
const auth = { isAdmin: true };
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => auth }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AccessSummary, AccessSwitchboard } from "@/components/leads/AccessSwitchboard";

const row = (o: Record<string, unknown>) => ({ uid: null, login: null, kind: null, name: "x", user_id: null, allowed: null, actual: null, actual_at: null, note: null, leads_paused: null, live_leads: 0, last_call_at: null, ...o });
const BOARD = [
  row({ uid: 132, login: "Giovannie", kind: "Agent", name: "Giovannie Scott-Ortiz", user_id: "u-gio", allowed: true, actual: "on", leads_paused: false }),
  row({ uid: 50, login: "wendell", kind: "Agent", name: "Wendell", user_id: "u-wen", allowed: false, actual: "off", leads_paused: false }),
  row({ uid: 134, login: "zach", kind: "Agent", name: "Zach", user_id: "u-zach", allowed: true, actual: "off", leads_paused: false }),
  row({ name: "Charles", user_id: "u-cha", leads_paused: false, live_leads: 25 }),
];
const show = (ui: React.ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>,
);

describe("AccessSwitchboard", () => {
  beforeEach(() => {
    auth.isAdmin = true;
    rpc.mockReset();
    rpc.mockImplementation((fn: string) => Promise.resolve(fn === "dialer_access_board" ? { data: BOARD, error: null } : { data: {}, error: null }));
  });

  it("lists every person with a dialer switch and a leads switch, and shows a switch that has not reached ReadyMode yet", async () => {
    show(<AccessSwitchboard />);
    expect(await screen.findByText("Giovannie Scott-Ortiz")).toBeInTheDocument();
    expect(screen.getAllByTestId("dialer-switch")).toHaveLength(3);
    expect(screen.getAllByTestId("leads-switch")).toHaveLength(4);
    expect(screen.getByText("Turning on…")).toBeInTheDocument();
    expect(screen.getByText("Holding leads, no dialer login")).toBeInTheDocument();
  });

  it("switching a dialer on saves the decision for that login", async () => {
    show(<AccessSwitchboard />);
    fireEvent.click(await screen.findByLabelText("Dialer login for Wendell"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("dialer_access_set", { p_uid: 50, p_on: true }));
  });

  it("switching leads off pauses that person's leads", async () => {
    show(<AccessSwitchboard />);
    fireEvent.click(await screen.findByLabelText("Leads for Charles"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("lead_view_pause_set", { p_user: "u-cha", p_on: true }));
  });

  it("says whether a switched-on login really signs in, and tests one on request", async () => {
    rpc.mockImplementation((fn: string) => Promise.resolve(fn === "dialer_access_board" ? { data: [
      row({ uid: 119, login: "Edwin", kind: "Agent", name: "Edwin Ac-lumor", user_id: "u-ed", allowed: true, actual: "on", leads_paused: false,
        signin_ok: false, signin_checked_at: new Date().toISOString(), signin_detail: "Does not sign in, even with a new password.", signin_login: "EdwinAcLumor", has_password: true }),
      row({ uid: 132, login: "Giovannie", kind: "Agent", name: "Giovannie Scott-Ortiz", user_id: "u-gio", allowed: true, actual: "on", leads_paused: false,
        signin_ok: true, signin_checked_at: new Date().toISOString(), signin_detail: "Signs in.", has_password: true }),
      row({ uid: 50, login: "wendell", kind: "Agent", name: "Wendell", user_id: "u-wen", allowed: false, actual: "off", leads_paused: false }),
      row({ uid: 10, login: "Manager", kind: "Admin", name: "Manager", allowed: true, actual: "on" }),
    ], error: null } : { data: {}, error: null }));
    show(<AccessSwitchboard />);
    expect(await screen.findByText(/Does not sign in, even with a new password\./)).toBeInTheDocument();
    expect(screen.getByText(/^Signs in\. \(checked/)).toBeInTheDocument();
    expect(screen.getByText("signs in as “EdwinAcLumor”")).toBeInTheDocument();
    // only agent logins that are on can be tested: not the off one, not the admin one
    expect(screen.getAllByTestId("test-login")).toHaveLength(2);
    fireEvent.click(screen.getByLabelText("Test the dialer login for Edwin Ac-lumor"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("dialer_access_check", { p_uid: 119 }));
  });

  it("Inactive is one tap on an agent login that is on, and closes that login for inactivity", async () => {
    rpc.mockImplementation((fn: string) => Promise.resolve(fn === "dialer_access_board" ? { data: [
      ...BOARD, row({ uid: 10, login: "Manager", kind: "Admin", name: "Manager", allowed: true, actual: "on" }),
    ], error: null } : fn === "dialer_inactive_board" ? { data: [], error: null } : { data: {}, error: null }));
    show(<AccessSwitchboard />);
    await screen.findByText("Giovannie Scott-Ortiz");
    // the two agent logins that are switched on: not the off one, not the admin one, not the person with no login
    expect(screen.getAllByTestId("mark-inactive")).toHaveLength(2);
    expect(screen.queryByLabelText("Turn Wendell off for inactivity")).toBeNull();
    expect(screen.queryByLabelText("Turn Manager off for inactivity")).toBeNull();
    fireEvent.click(screen.getByLabelText("Turn Giovannie Scott-Ortiz off for inactivity"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("dialer_access_inactive", { p_uid: 132 }));
  });

  it("a login that is off for inactivity says so, says whether the team was told, and comes back with one tap", async () => {
    const since = new Date(Date.now() - 2 * 60_000).toISOString();
    rpc.mockImplementation((fn: string) => Promise.resolve(fn === "dialer_access_board" ? { data: [
      row({ uid: 132, login: "Giovannie", kind: "Agent", name: "Giovannie Scott-Ortiz", user_id: "u-gio", allowed: false, actual: "off", note: "Off for inactivity", leads_paused: true }),
      row({ uid: 134, login: "zach", kind: "Agent", name: "Zach", user_id: "u-zach", allowed: false, actual: "on", note: "Off for inactivity", leads_paused: true }),
      row({ uid: 50, login: "wendell", kind: "Agent", name: "Wendell", user_id: "u-wen", allowed: false, actual: "off", note: "Off with leads", leads_paused: true }),
    ], error: null } : fn === "dialer_inactive_board" ? { data: [
      { uid: 132, since, leads_hidden: true, slack: true, discord: true },
      { uid: 134, since, leads_hidden: true, slack: false, discord: false },
    ], error: null } : { data: {}, error: null }));
    show(<AccessSwitchboard />);
    await screen.findByText("Giovannie Scott-Ortiz");
    const lines = (await screen.findAllByTestId("inactive-line")).map((l) => l.textContent);
    expect(lines).toHaveLength(2);
    // rows that need a look (still switching off) are listed first, so match without relying on order
    expect(lines.filter((l) => /^Turned off for inactivity .*Slack and Discord were told\.$/.test(l ?? ""))).toHaveLength(1);
    expect(lines.join(" ")).toMatch(/Slack and Discord are told as soon as the dialer is off/);
    // a login that is off for another reason keeps its own note and gets no Back on
    expect(screen.getByText("Off with leads")).toBeInTheDocument();
    expect(screen.getAllByTestId("back-on")).toHaveLength(2);
    expect(screen.queryByTestId("mark-inactive")).toBeNull();
    fireEvent.click(screen.getByLabelText("Bring Giovannie Scott-Ortiz back on"));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("dialer_access_active", { p_uid: 132 }));
  });

  it("works as before on a database that does not have the inactive list yet", async () => {
    rpc.mockImplementation((fn: string) => Promise.resolve(fn === "dialer_access_board" ? { data: BOARD, error: null }
      : fn === "dialer_inactive_board" ? { data: null, error: { message: "Could not find the function public.dialer_inactive_board" } } : { data: {}, error: null }));
    show(<AccessSwitchboard />);
    expect(await screen.findByText("Giovannie Scott-Ortiz")).toBeInTheDocument();
    expect(screen.getAllByTestId("dialer-switch")).toHaveLength(3);
    expect(screen.queryByTestId("inactive-line")).toBeNull();
  });

  it("shows nothing to switch when the database says owner only", async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: "Owner only." } }));
    show(<><AccessSummary /><AccessSwitchboard /></>);
    expect(await screen.findByTestId("access-owner-only")).toBeInTheDocument();
    expect(screen.queryByTestId("access-summary")).toBeNull();
    expect(screen.queryByTestId("dialer-switch")).toBeNull();
  });

  it("does not ask the database at all for someone who is not an admin", () => {
    auth.isAdmin = false;
    show(<><AccessSummary /><AccessSwitchboard /></>);
    expect(screen.getByTestId("access-owner-only")).toBeInTheDocument();
    expect(rpc).not.toHaveBeenCalled();
  });

  it("the summary counts agent logins that are on and off", async () => {
    show(<AccessSummary />);
    expect(await screen.findByText(/2 agent logins on, 1 off/)).toBeInTheDocument();
  });
});

describe("AccessSwitchboard filters", () => {
  it("the Off tile shows only people whose dialer is off, grouped under one heading", async () => {
    rpc.mockReset();
    rpc.mockImplementation((fn: string) => Promise.resolve(fn === "dialer_access_board" ? { data: BOARD, error: null } : { data: {}, error: null }));
    auth.isAdmin = true;
    show(<AccessSwitchboard />);
    await screen.findByText("Giovannie Scott-Ortiz");
    expect(screen.getByText("Needs a look", { selector: "h3" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("access-show-off"));
    expect(screen.queryByText("Giovannie Scott-Ortiz")).toBeNull();
    expect(screen.getByText("Wendell")).toBeInTheDocument();
    expect(screen.getByText("Dialer off", { selector: "h3" })).toBeInTheDocument();
  });
});
