import "@testing-library/jest-dom/vitest";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ inventory: {ok:false} as Record<string, unknown>, admin: false, value: {} as Record<string, unknown>, request: vi.fn() }));
vi.mock("@/integrations/supabase/client",()=>({supabase:{rpc:session.request}}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "agent", email: "agent@example.com" }, isAdmin: session.admin, isManager: false, isLoading: false }) }));
vi.mock("@/lib/galaxyDialerQueries", async (load) => ({
  ...(await load<typeof import("@/lib/galaxyDialerQueries")>()),
  loadCallFirst: async () => [],
  loadPulse: async () => ({lines: []}),
  loadDialerSession: () => Promise.resolve(session.value),
  loadMyDialerLeads: () => Promise.resolve(session.inventory),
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
beforeEach(() => { session.inventory = {ok:false}; session.admin = false; session.value = { ok: false }; session.request.mockReset(); });

it("tells an agent whose seat is off what to tap, and never to dial somewhere else", async () => {
  open();
  expect(await screen.findByText("Your dialer seat is not on.")).toBeVisible();
  // MP-316: the button on this page, not a manager with nothing to tap. Only Sam switches seats on.
  expect(document.body.textContent).toContain("Tap Request dialer access below. Sam switches seats on.");
  expect(document.body.textContent).not.toMatch(/ask your manager/i);
  expect(screen.getByRole("button", { name: "Request dialer access" })).toBeVisible();
  expect(screen.getByRole("link", { name: "Support Desk" })).toHaveAttribute("href", "/dashboard/help?tab=desk");
  expect(screen.getByRole("link", { name: "My Leads" })).toHaveAttribute("href", "/dashboard/my-leads");
  expect(document.body.textContent).not.toMatch(/where you dial today|readymode/i);
});

it("says a seat that is on but has no lead line needs a line, not a seat", async () => {
  session.value = { ok: true, campaigns: [] };
  open();
  expect(await screen.findByText("No lead line on your seat yet.")).toBeVisible();
  expect(document.body.textContent).toContain("Tap Request dialer access below and Sam adds one.");
});

it("requests native access directly and leaves the assigned calling route available", async () => {
  session.value={ok:true,campaigns:[]};
  session.request.mockResolvedValue({data:{request_id:"request-fixture"},error:null});
  open();
  fireEvent.click(await screen.findByRole("button",{name:"Request dialer access"}));
  await waitFor(()=>expect(session.request).toHaveBeenCalledWith("apex_request_dialer_access"));
  expect(await screen.findByRole("link",{name:"Track request"})).toBeVisible();
  expect(screen.getByRole("link",{name:"Call assigned leads"})).toHaveAttribute("href","/dashboard/my-leads");
});

it.each([true, false])("picks only lead type and never state (admin %s)", async (admin) => {
  session.admin = admin;
  session.value = { ok: true, pos_access: "private", login: "fixture", campaigns: ["GXHIVET", "GXHIFEX", "GXOHVET", "GXOHFEX"] };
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

it("hides POS for a seat without policy assignments", async () => {
  session.value = { ok: true, login: "fixture", campaigns: ["GXWIVET"] };
  open();
  expect(await screen.findByRole("radio", { name: /Veterans/ })).toBeVisible();
  expect(screen.queryByRole("radio", { name: /POS/ })).toBeNull();
});

it("starts only the authenticated agent's POS item IDs", async () => {
  const { useAssignedDialQueue } = await import("@/lib/assignedDialQueue");
  session.value = { ok: true, login: "fixture", pos_access: "assigned", campaigns: ["GXWIVET"] };
  session.request.mockResolvedValue({data:["fixture-item"],error:null});
  open();
  fireEvent.click(await screen.findByRole("radio", { name: /POS/ }));
  await screen.findByText(/assigned policyholders ready/);
  fireEvent.click(screen.getByRole("button", { name: /Start POS auto-dial/ }));
  await waitFor(() => expect(useAssignedDialQueue.getState().queue?.items[0].item_id).toBe("fixture-item"));
  expect(useDialerEngine.getState().posRunning).toBe(false);
  act(() => { useAssignedDialQueue.getState().clear(); useDialerEngine.getState().restart(); });
});

it("shows the line status in the top bar before the header buttons, and no italic headline", async () => {
  session.value = { ok: true, login: "fixture", campaigns: ["GXWIVET"] };
  const { container } = open();
  await screen.findByRole("radio", { name: /Veterans/ });
  const bar = container.querySelector(".galaxy-dialer__bar") as HTMLElement;
  const pill = bar.querySelector(".galaxy-dialer__pill:not(.galaxy-dialer__pill--btn)") as HTMLElement;
  const firstButton = bar.querySelector(".galaxy-dialer__tools") as HTMLElement;
  expect(pill.textContent).toMatch(/Line ready|Connecting/);
  expect(Boolean(pill.compareDocumentPosition(firstButton) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);
  expect(container.querySelectorAll(".galaxy-dialer__hero .galaxy-dialer__pill:not(.galaxy-dialer__pill--btn)")).toHaveLength(0);
});

it("uses callable stock across states and rechecks closed lines without starting a call", async () => {
  session.value = { ok: true, campaigns: ["GXWIVET", "GXOHVET", "GXOHFEX"] };
  const line = (id: string, ready: number) => ({ id, ready, on: true, leads: 900 });
  session.inventory = { ok: true, fresh: true, campaigns: [line("GXWIVET",0), line("GXOHVET",2), line("GXOHFEX",0)] };
  open();
  expect(await screen.findByRole("radio", {name:/Veterans.*Ready now/})).toBeChecked();
  fireEvent.click(screen.getByRole("radio", {name:/Final expense.*None ready/}));
  expect(screen.getByRole("link", {name:"Open My Leads"})).toHaveAttribute("href","/dashboard/my-leads");
  expect(screen.getByRole("button", {name:"No calls ready"})).toBeDisabled();
  session.inventory = { ...session.inventory, fresh:false };
  fireEvent.click(screen.getByRole("button", {name:"Check availability"}));
  expect(await screen.findByRole("radio", {name:/Final expense.*Unconfirmed/})).toBeChecked();
  expect(screen.getByRole("button", {name:"Start dialing"})).toBeEnabled();
  expect(useDialerEngine.getState().run).toBeNull();
});

it("can select and leave policyholders on a pool-only seat", async () => {
  session.value = { ok: true, campaigns:["GXPOOL"], pos_access:"private", login:"fixture" };
  open();
  fireEvent.click(await screen.findByRole("radio", {name:/Policyholders/}));
  expect(await screen.findByText(/No eligible POS/)).toBeVisible();
  expect(screen.getByRole("button", {name:/Start POS/})).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", {name:"Regular line"}));
  expect(screen.getByRole("button", {name:"Start dialing"})).toBeEnabled();
});
