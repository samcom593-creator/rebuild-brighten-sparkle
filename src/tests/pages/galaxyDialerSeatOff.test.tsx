import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "agent", email: "agent@example.com" }, isAdmin: false, isManager: false, isLoading: false }) }));
vi.mock("@/lib/galaxyDialerQueries", async (load) => ({
  ...(await load<typeof import("@/lib/galaxyDialerQueries")>()),
  loadDialerSession: () => Promise.resolve(session.value),
  loadMyDialerLeads: () => Promise.resolve({ ok: false }),
}));
vi.mock("@/lib/galaxyDialer", async (load) => ({
  ...(await load<typeof import("@/lib/galaxyDialer")>()),
  probeDialer: () => Promise.resolve(true),
}));
vi.mock("@/components/dialer/GalaxyDialerDues", () => ({ GalaxyDialerDues: () => null }));
vi.mock("@/components/dialer/GalaxyLiveFloor", () => ({ GalaxyLiveFloor: () => null, loadCanSupervise: () => Promise.resolve(false) }));

import GalaxyDialer from "@/pages/GalaxyDialer";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";

const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><GalaxyDialer /></MemoryRouter>
  </QueryClientProvider>,
);
beforeEach(() => { session.value = { ok: false }; });

it("tells an agent whose seat is off who to ask, and never to dial somewhere else", async () => {
  open();
  expect(await screen.findByText("Your dialer seat is not on.")).toBeVisible();
  expect(screen.getByRole("link", { name: "open a ticket in Support Desk" })).toHaveAttribute("href", "/dashboard/help?tab=desk");
  expect(screen.getByRole("link", { name: "My Leads" })).toHaveAttribute("href", "/dashboard/my-leads");
  expect(document.body.textContent).not.toMatch(/where you dial today|readymode/i);
});

it("says a seat that is on but has no lead line needs a line, not a seat", async () => {
  session.value = { ok: true, campaigns: [] };
  open();
  expect(await screen.findByText("No lead line on your seat yet.")).toBeVisible();
});


it("recovers an enabled seat when the office assigns its line without reloading the page", async () => {
  session.value = { ok: true, campaigns: [] };
  open();
  await screen.findByText("No lead line on your seat yet.");
  session.value = { ok: true, campaigns: ["GXTXVET"] };
  fireEvent.click(screen.getByRole("button", { name: "Refresh seat" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Start dialing" })).toBeEnabled());
});

it("rechecks routing before starting and never launches a stale campaign", async () => {
  useDialerEngine.getState().restart();
  session.value = { ok: true, campaigns: ["GXTXVET"] };
  open();
  const start = await screen.findByRole("button", { name: "Start dialing" });
  await waitFor(() => expect(start).toBeEnabled());
  // Background routing changes after the first read, before the agent starts.
  session.value = { ok: true, campaigns: ["GXLAVET"] };
  fireEvent.click(start);
  expect(await screen.findByText(/Your line assignment changed/)).toBeVisible();
  expect(useDialerEngine.getState().run).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Start dialing" }));
  await waitFor(() => expect(useDialerEngine.getState().run?.campaign).toBe("GXLAVET"));
  act(() => useDialerEngine.getState().restart());
});
