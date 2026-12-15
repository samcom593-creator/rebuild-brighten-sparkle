import { fireEvent, render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import type { DialerFloor, FloorSeat } from "@/lib/galaxyDialer";

const fixture = vi.hoisted(() => ({ floor: null as DialerFloor | null }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: async (name: string) => ({
      error: null,
      data: name === "galaxy_owner_dialer_floor" ? fixture.floor : name === "galaxy_owner_dialer_billing" ? { seats: [] } : null,
    }),
  },
}));
vi.mock("@/components/dialer/GalaxyDialerDues", () => ({ GalaxyDialerOwnerDues: () => null }));

import { GalaxyDialerOwnerMenu } from "@/components/dialer/GalaxyDialerOwnerMenu";

function seat(name: string, values: Partial<FloorSeat>): FloorSeat {
  return { user_id: name, name, mine: false, dialer_user: name.toLowerCase(), on: true, can_switch: true,
    campaigns: ["GXILVET"], states: ["IL"], status: "offline", status_at: null,
    calls_today: 0, talk_today: 0, access_sent_at: null, ...values };
}

describe("Team dialer activity", () => {
  it("ranks actual activity, surfaces idle agents and links to the selected seat's recordings", async () => {
    fixture.floor = {
      fresh: true, taken_at: new Date().toISOString(), campaigns: [],
      attempts: { dialed: 4911, veterans: 3296 },
      seats: [
        seat("Abram", { calls_today: 7, apps_today: 2, talks_today: 1, talks_5m_today: 0, callbacks_today: 1 }),
        seat("Zoey", { calls_today: 44, apps_today: 1, talks_today: 12, talks_5m_today: 5, callbacks_today: 4,
          status: "ready", status_at: new Date(Date.now() - 43 * 60_000).toISOString() }),
      ],
      unseated_agents: [{ agent_id: "agent-riley", name: "Riley", apps_today: 0, has_portal_login: false }],
    };
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<MemoryRouter><QueryClientProvider client={qc}><GalaxyDialerOwnerMenu /></QueryClientProvider></MemoryRouter>);
    const anchor = await screen.findByRole("link", { name: "Review calls for Zoey" });
    const section = anchor.closest("details")!;
    const rows = within(section).getAllByRole("listitem");
    expect(rows[0]).toHaveTextContent("Zoey");
    expect(rows[0]).toHaveTextContent("5 calls 5 min+");
    expect(rows[0]).toHaveTextContent("Waiting for a call");
    expect(rows[0]).toHaveTextContent("4 callbacks");
    expect(anchor).toHaveAttribute("href", "/dashboard/recordings?view=team&seat=zoey");
    expect(screen.getByText("4,911")).toBeVisible();
    fireEvent.change(within(section).getByLabelText("Rank by"), { target: { value: "apps_today" } });
    expect(within(section).getAllByRole("listitem")[0]).toHaveTextContent("Abram");
    fireEvent.change(within(section).getByLabelText("Show"), { target: { value: "wait-60" } });
    expect(within(section).getAllByRole("listitem")).toHaveLength(1);
    expect(within(section).getByRole("listitem")).toHaveTextContent("Zoey");
    fireEvent.change(within(section).getByLabelText("Show"), { target: { value: "no-seat" } });
    expect(within(section).getByRole("listitem")).toHaveTextContent("Riley");
    expect(within(section).getByText("Needs a portal login")).toBeVisible();
  });
});
