import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LeadAccessStatus } from "@/integrations/supabase/workflow-rpcs";

const { rpc, inventory, identity } = vi.hoisted(() => ({ rpc: vi.fn(), inventory: vi.fn(), identity: { id: "learner-a" } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: identity }) }));
import { LeadAccessGate } from "@/components/leads/LeadAccessGate";

// What the server answers since 2026-12-09: unfinished training and an unverified licence are
// facts for Home's coaching card, never a reason to close Leads.
function state(overrides: Partial<LeadAccessStatus> = {}): LeadAccessStatus {
  return { allowed: true, workspace_eligible: true, license_verified: false, license_required: false,
    course_complete: false, course_required: false, course_passed_count: 2, has_recorded_sale: false,
    paused_by_owner: false, ...overrides };
}
const paused = (overrides: Partial<LeadAccessStatus> = {}) => state({ allowed: false, paused_by_owner: true, ...overrides });
function Leads() { inventory(); return <div>Private lead inventory</div>; }
function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  render(<MemoryRouter><QueryClientProvider client={client}><LeadAccessGate><Leads /></LeadAccessGate></QueryClientProvider></MemoryRouter>);
  return client;
}
const noTrainingWall = () => {
  expect(screen.queryByText(/sales course/i)).toBeNull();
  expect(screen.queryByText(/lessons passed/i)).toBeNull();
  expect(screen.queryByText(/license/i)).toBeNull();
  expect(document.querySelector('a[href="/dashboard/training/sales-course"]')).toBeNull();
  expect(document.querySelector('a[href="/dashboard/contracting-profile"]')).toBeNull();
};

beforeEach(() => { vi.resetAllMocks(); identity.id = "learner-a"; rpc.mockResolvedValue({ data: state(), error: null }); });

describe("lead access", () => {
  it("does not mount lead inventory while access is being checked", () => {
    rpc.mockReturnValue(new Promise(() => {}));
    open();
    expect(screen.getByRole("status")).toHaveTextContent("Checking your access");
    expect(screen.getByRole("link", { name: "Back Home" })).toHaveAttribute("href", "/dashboard");
    noTrainingWall();
    expect(inventory).not.toHaveBeenCalled();
  });

  it("opens leads for an agent with no sale, an unfinished course and an unverified licence (2026-12-09 lockout)", async () => {
    rpc.mockResolvedValue({ data: state({ course_passed_count: 5 }), error: null });
    open();
    expect(await screen.findByText("Private lead inventory")).toBeVisible();
    expect(inventory).toHaveBeenCalled();
    noTrainingWall();
  });

  it("never shows a training or licence checklist, even if an older answer still asks for one", async () => {
    rpc.mockResolvedValue({ data: state({ allowed: false, license_required: true, course_required: true }), error: null });
    open();
    expect(await screen.findByRole("alert")).toBeVisible();
    noTrainingWall();
    expect(inventory).not.toHaveBeenCalled();
  });

  it("rechecks a finished-training signal only for the current login", async () => {
    rpc.mockResolvedValue({ data: paused(), error: null });
    open();
    await screen.findByRole("heading", { name: "Your leads are paused" });
    const initialCalls = rpc.mock.calls.length;
    fireEvent(window, new CustomEvent("galaxy-training-finished", { detail: { userId: "someone-else" } }));
    expect(rpc).toHaveBeenCalledTimes(initialCalls);
    rpc.mockResolvedValue({ data: state(), error: null });
    fireEvent(window, new CustomEvent("galaxy-training-finished", { detail: { userId: "learner-a" } }));
    expect(await screen.findByText("Private lead inventory")).toBeVisible();
    expect(rpc).toHaveBeenCalledTimes(initialCalls + 1);
  });

  it("rechecks a matching signal from another tab and never trusts the event as admission", async () => {
    rpc.mockResolvedValue({ data: paused(), error: null });
    open();
    await screen.findByRole("heading", { name: "Your leads are paused" });
    const initialCalls = rpc.mock.calls.length;
    fireEvent(window, new StorageEvent("storage", { key: "galaxy-training-finished", newValue: JSON.stringify({ userId: "learner-a" }) }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(initialCalls + 1));
    expect(inventory).not.toHaveBeenCalled();
  });

  it("keeps inventory closed when verification fails and opens it after a successful retry", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Service unavailable" } });
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t verify your lead access");
    noTrainingWall();
    expect(inventory).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: state(), error: null });
    fireEvent.click(screen.getByRole("button", { name: "Retry access check" }));
    expect(await screen.findByText("Private lead inventory")).toBeVisible();
  });

  it("rejects an answer that allows leads without team clearance, and says so when clearance is missing", async () => {
    rpc.mockResolvedValue({ data: state({ allowed: true, workspace_eligible: false }), error: null });
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t verify");
    expect(inventory).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: state({ allowed: false, workspace_eligible: false }), error: null });
    fireEvent.click(screen.getByRole("button", { name: "Retry access check" }));
    expect(await screen.findByText(/account is not cleared for Leads/)).toBeVisible();
    // MP-316: a working next step instead of "ask your manager".
    expect(screen.getByRole("link", { name: "Ask for Leads access" })).toHaveAttribute("href", "/dashboard/help?tab=desk&need=leads-access");
    expect(document.body.textContent).not.toMatch(/ask your manager/i);
    noTrainingWall();
    expect(inventory).not.toHaveBeenCalled();
  });

  it("offers no request button while the check is pending or has failed", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Service unavailable" } });
    open();
    await screen.findByRole("alert");
    expect(screen.queryByRole("link", { name: "Ask for Leads access" })).toBeNull();
    expect(screen.queryByRole("link", { name: "Message Sam" })).toBeNull();
  });
});

describe("owner pause", () => {
  it("tells a paused agent what to do and keeps lead inventory unmounted", async () => {
    rpc.mockResolvedValue({ data: paused({ course_passed_count: 0 }), error: null });
    open();
    expect(await screen.findByRole("heading", { name: "Your leads are paused" })).toBeVisible();
    expect(screen.getByText(/Get on camera in the Discord room and message Sam/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Message Sam" })).toHaveAttribute("href", "/dashboard/help?tab=desk&need=leads-paused");
    expect(screen.queryByRole("link", { name: "Ask for Leads access" })).toBeNull();
    noTrainingWall();
    expect(inventory).not.toHaveBeenCalled();
  });
});
