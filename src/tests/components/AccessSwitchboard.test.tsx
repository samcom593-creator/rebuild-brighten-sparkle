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
