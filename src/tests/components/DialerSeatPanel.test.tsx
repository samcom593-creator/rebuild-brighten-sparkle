import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true }) }));
import { DialerSeatPanel } from "@/components/leads/DialerSeatPanel";

const seat = (o: Record<string, unknown>) => ({ user_id: "u-king", login: "ktaylor", name: "King Taylor", on: false, can_switch: true, inactive: false, states: 1, on_call: false, leads_paused: false, live_leads: 0, ...o });
let seats: Array<Record<string, unknown>> = [];
const show = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><DialerSeatPanel userId="u-king" /></MemoryRouter></QueryClientProvider>);

describe("a person's dialer seat in Lead Manager", () => {
  beforeEach(() => {
    seats = [seat({}), seat({ user_id: "u-other", on: true })];
    rpc.mockReset();
    rpc.mockImplementation((fn: string) => {
      if (fn === "galaxy_owner_dialer_seat") seats = seats.map((s) => (s.user_id === "u-king" ? { ...s, on: true } : s));
      return Promise.resolve({ data: fn === "galaxy_seat_board" ? seats : {}, error: null });
    });
  });

  it("turns on the Galaxy seat and never asks for a ReadyMode login", async () => {
    show();
    expect(await screen.findByText("Dialer seat is off.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByText("Dialer seat is on.")).toBeInTheDocument();
    expect(rpc).toHaveBeenCalledWith("galaxy_owner_dialer_seat", { p_user_id: "u-king", p_on: true });
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    expect(rpc.mock.calls.map(([fn]) => fn)).not.toContain("dialer_login_request");
  });

  it("says so when the switch is refused, and keeps the button", async () => {
    show();
    await screen.findByText("Dialer seat is off.");
    rpc.mockImplementation((fn: string) => Promise.resolve(fn === "galaxy_seat_board" ? { data: seats, error: null } : { data: null, error: { message: "owner only" } }));
    fireEvent.click(screen.getByRole("button", { name: "Turn on" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("That did not go through");
    expect(screen.getByRole("button", { name: "Turn on" })).toBeEnabled();
  });

  it("sends someone who is off for inactivity to the switches, where their leads come back too", async () => {
    seats = [seat({ inactive: true })];
    show();
    expect(await screen.findByText("Dialer seat is off for inactivity.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Turn on" })).toBeNull();
    expect(screen.getByRole("link", { name: "Dialer switches" })).toHaveAttribute("href", "/dashboard/lead-manager?view=access");
  });

  it("says when they have no seat", async () => {
    seats = [];
    show();
    expect(await screen.findByText("No dialer seat yet.")).toBeInTheDocument();
  });

  it("shows nothing to anyone the database refuses", async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: null, error: { message: "Owner only." } }));
    const { container } = show();
    await waitFor(() => expect(rpc).toHaveBeenCalled());
    expect(container.querySelector("[data-testid=dialer-seat-panel]")).toBeNull();
  });
});
