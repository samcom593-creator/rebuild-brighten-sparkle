import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import type { DialerState } from "@/lib/galaxyDialer";

const fake = vi.hoisted(() => ({ state: null as DialerState | null, send: vi.fn() }));
vi.mock("@/hooks/useDialerState", () => ({
  useDialerState: () => ({ state: fake.state, loaded: true, stale: false, statusSeenAt: Date.now(), callSeenAt: null }),
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { rpc: async () => ({ error: null, data: [] }) },
}));
vi.mock("@/lib/galaxyDialer", async (original) => ({
  ...(await original<typeof import("@/lib/galaxyDialer")>()),
  sendDialerCommand: fake.send,
}));
vi.mock("@/components/dialer/GalaxyDialPad", () => ({ GalaxyDialPad: () => null }));

import { GalaxyCallScreen } from "@/components/dialer/GalaxyCallScreen";

function Fixture() {
  const location = useLocation();
  return <><span data-testid="location">{location.pathname}</span><GalaxyCallScreen
    session={{ login: "synthetic-seat", pass: "synthetic" }} agentName="Synthetic"
    compact={location.pathname !== "/dashboard/dialer"} engineShown={false}
    onRestart={() => {}} onToggleEngine={() => {}} /></>;
}

it("navigates to Pipeline with the ready dock and without sending Pause", async () => {
  const now = new Date().toISOString();
  fake.state = { dialer_user: "synthetic-seat", status: "paused", status_at: now, updated_at: now,
    lead_id: null, lead: null, call_started_at: null, alert: null, alert_at: null, session_started_at: now };
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = () => <MemoryRouter initialEntries={["/dashboard/dialer"]}><QueryClientProvider client={qc}><Fixture /></QueryClientProvider></MemoryRouter>;
  const { rerender } = render(tree());
  fake.state = { ...fake.state, status: "ready", updated_at: new Date(Date.now()+5).toISOString() };
  rerender(tree());
  fireEvent.click(await screen.findByRole("link", { name: "My Pipeline · keep dialing" }));
  expect(screen.getByTestId("location")).toHaveTextContent("/dashboard/agent-pipeline");
  expect(screen.getByText("Dialer stays on")).toBeVisible();
  expect(fake.send).not.toHaveBeenCalled();
});
