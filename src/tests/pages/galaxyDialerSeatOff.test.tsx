import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ admin: false, value: {} as Record<string, unknown> }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "agent", email: "agent@example.com" }, isAdmin: session.admin, isManager: false, isLoading: false }) }));
vi.mock("@/lib/galaxyDialerQueries", async (load) => ({
  ...(await load<typeof import("@/lib/galaxyDialerQueries")>()),
  loadCallFirst: async () => [],
  loadPulse: async () => ({lines: []}),
  loadDialerSession: () => Promise.resolve(session.value),
  loadMyDialerLeads: () => Promise.resolve({ ok: false }),
}));
vi.mock("@/components/dialer/GalaxyDialerDues", () => ({ GalaxyDialerDues: () => null }));
vi.mock("@/components/dialer/GalaxyLiveFloor", () => ({ GalaxyLiveFloor: () => null, loadCanSupervise: () => Promise.resolve(false) }));

import GalaxyDialer from "@/pages/GalaxyDialer";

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

it.each([true, false])("picks only lead type and never state (admin %s)", async (admin) => {
  session.admin = admin;
  session.value = { ok: true, login: "fixture", campaigns: ["GXHIVET", "GXHIFEX", "GXOHVET", "GXOHFEX"] };
  open();
  fireEvent.click(await screen.findByRole("radio", { name: /POS/ }));
  expect(screen.queryByRole("combobox")).toBeNull();
  expect(screen.queryByText(/State to dial/i)).toBeNull();
  expect(await screen.findByText(/No eligible POS/)).toBeVisible();
  expect(screen.getByRole("radio", { name: /POS/ })).toBeChecked();
  expect(screen.getByRole("radio", { name: /Veterans/ })).not.toBeChecked();
  fireEvent.click(screen.getByRole("radio", { name: /Final expense/ }));
  expect(screen.getByRole("radio", { name: /Final expense/ })).toBeChecked();
});
