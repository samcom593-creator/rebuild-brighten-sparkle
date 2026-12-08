import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LeadAccessStatus } from "@/integrations/supabase/workflow-rpcs";

const { rpc, inventory, identity } = vi.hoisted(() => ({ rpc: vi.fn(), inventory: vi.fn(), identity: { id: "learner-a" } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: identity }) }));
import { LeadAccessGate } from "@/components/leads/LeadAccessGate";

function state(overrides: Partial<LeadAccessStatus> = {}): LeadAccessStatus {
  return { allowed: false, workspace_eligible: true, license_verified: false, license_required: true,
    course_complete: false, course_required: true, course_passed_count: 2, has_recorded_sale: false, ...overrides };
}
function Leads() { inventory(); return <div>Private lead inventory</div>; }
function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  render(<MemoryRouter><QueryClientProvider client={client}><LeadAccessGate><Leads /></LeadAccessGate></QueryClientProvider></MemoryRouter>);
  return client;
}

beforeEach(() => { vi.resetAllMocks(); identity.id = "learner-a"; rpc.mockResolvedValue({ data: state(), error: null }); });

describe("lead access requirements", () => {
  it("does not mount lead inventory while access is being checked", () => {
    rpc.mockReturnValue(new Promise(() => {}));
    open();
    expect(screen.getByRole("status")).toHaveTextContent("Checking your license and training");
    expect(screen.getByRole("link", { name: "Back Home" })).toHaveAttribute("href", "/dashboard");
    expect(inventory).not.toHaveBeenCalled();
  });

  it("shows both missing requirements and the actual submission and learning routes", async () => {
    open();
    expect(await screen.findByRole("link", { name: "Update license details" })).toHaveAttribute("href", "/dashboard/contracting-profile");
    expect(screen.getByRole("link", { name: "Licensing guide" })).toHaveAttribute("href", "/get-licensed");
    expect(screen.getByRole("link", { name: "Continue sales course" })).toHaveAttribute("href", "/dashboard/training/sales-course");
    expect(screen.getByText(/2 of 6 lessons passed/)).toBeVisible();
    expect(inventory).not.toHaveBeenCalled();
  });

  it("requires license verification from an experienced seller without asking for course replay", async () => {
    rpc.mockResolvedValue({ data: state({ course_required: false, course_passed_count: 0, has_recorded_sale: true }), error: null });
    open();
    expect(await screen.findByText(/Your prior sales satisfy/)).toBeVisible();
    expect(screen.getByRole("link", { name: "Update license details" })).toBeVisible();
    expect(screen.queryByRole("link", { name: "Continue sales course" })).toBeNull();
    expect(inventory).not.toHaveBeenCalled();
  });

  it("mounts lead inventory for a verified producer without fabricated course passes", async () => {
    rpc.mockResolvedValue({ data: state({ allowed: true, license_verified: true, course_required: false,
      course_passed_count: 0, has_recorded_sale: true }), error: null });
    open();
    expect(await screen.findByText("Private lead inventory")).toBeVisible();
    expect(inventory).toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "Before you open Leads" })).toBeNull();
  });

  it("rechecks a persisted completion signal only for the current login", async () => {
    rpc.mockResolvedValue({ data: state({ license_verified: true }), error: null });
    open();
    await screen.findByRole("link", { name: "Continue sales course" });
    const initialCalls = rpc.mock.calls.length;
    fireEvent(window, new CustomEvent("galaxy-training-finished", { detail: { userId: "someone-else" } }));
    expect(rpc).toHaveBeenCalledTimes(initialCalls);
    rpc.mockResolvedValue({ data: state({ allowed: true, license_verified: true, course_complete: true, course_passed_count: 6 }), error: null });
    fireEvent(window, new CustomEvent("galaxy-training-finished", { detail: { userId: "learner-a" } }));
    expect(await screen.findByText("Private lead inventory")).toBeVisible();
    expect(rpc).toHaveBeenCalledTimes(initialCalls + 1);
  });

  it("rechecks matching completion from another tab and never trusts the event as admission", async () => {
    open();
    await screen.findByRole("link", { name: "Continue sales course" });
    const initialCalls = rpc.mock.calls.length;
    fireEvent(window, new StorageEvent("storage", { key: "galaxy-training-finished", newValue: JSON.stringify({ userId: "learner-a" }) }));
    await waitFor(() => expect(rpc).toHaveBeenCalledTimes(initialCalls + 1));
    expect(inventory).not.toHaveBeenCalled();
  });

  it("keeps inventory closed when verification fails and opens it after a successful retry", async () => {
    rpc.mockResolvedValue({ data: null, error: { message: "Service unavailable" } });
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t verify your lead access");
    expect(inventory).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: state({ allowed: true, license_verified: true, course_complete: true, course_passed_count: 6 }), error: null });
    fireEvent.click(screen.getByRole("button", { name: "Retry access check" }));
    expect(await screen.findByText("Private lead inventory")).toBeVisible();
  });

  it("rejects inconsistent allowed responses and preserves workspace eligibility", async () => {
    rpc.mockResolvedValue({ data: state({ allowed: true }), error: null });
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t verify");
    expect(inventory).not.toHaveBeenCalled();
    rpc.mockResolvedValue({ data: state({ workspace_eligible: false }), error: null });
    fireEvent.click(screen.getByRole("button", { name: "Retry access check" }));
    expect(await screen.findByText(/account is not cleared for Leads/)).toBeVisible();
    expect(inventory).not.toHaveBeenCalled();
  });
});

describe("owner pause", () => {
  it("tells a paused agent what to do and keeps lead inventory unmounted", async () => {
    rpc.mockResolvedValue({ data: state({ license_required: false, license_verified: true, course_required: false, paused_by_owner: true }), error: null });
    open();
    expect(await screen.findByRole("heading", { name: "Your leads are paused" })).toBeVisible();
    expect(screen.getByText(/Get on camera in the Discord room and message Sam/)).toBeVisible();
    expect(screen.queryByRole("heading", { name: "Before you open Leads" })).toBeNull();
    expect(inventory).not.toHaveBeenCalled();
  });
});
