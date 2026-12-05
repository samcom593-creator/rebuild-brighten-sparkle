import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { isAdmin: true, isVa: false, isVaManager: false },
  prospects: vi.fn(),
  authorize: vi.fn(),
  dial: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth, useOptionalAuth: () => mocks.auth }));
vi.mock("@/hooks/usePageTitle", () => ({ usePageTitle: vi.fn() }));
vi.mock("@/components/recruiting/RecruitingWorkspaceNav", () => ({ RecruitingWorkspaceNav: () => null }));
vi.mock("@/components/onboarding/QuickAddAgentDialog", () => ({ QuickAddAgentDialog: () => null }));
vi.mock("@/integrations/supabase/client", () => {
  const thenable = (result: () => Promise<unknown>) => {
    const query: Record<string, unknown> = {};
    for (const method of ["select", "eq", "order", "limit"]) query[method] = () => query;
    query.maybeSingle = () => result();
    query.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => result().then(resolve, reject);
    return query;
  };
  return {
    supabase: {
      rpc: (fn: string, args?: Record<string, unknown>) =>
        fn === "licensed_prospects" ? mocks.prospects()
          : fn === "queue_apex_contact_action" ? mocks.authorize(args)
          : Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } }),
      from: () => thenable(() => Promise.resolve({ data: [], error: null })),
      functions: { invoke: vi.fn() },
      auth: { getUser: vi.fn() },
    },
  };
});

vi.mock("@/lib/phone", async (original) => ({
  ...await original<typeof import("@/lib/phone")>(),
  startPhoneCall: mocks.dial,
}));
import LicensedInbox from "@/pages/LicensedInbox";

const prospect = {
  id: "app-jordan", first_name: "Jordan", last_name: "Fixture", phone: "6025550101",
  state: "AZ", license_status: "licensed", record_status: "new",
  created_at: "2026-12-01T12:00:00Z", came_from: "applied", records: 1,
};

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><LicensedInbox /></MemoryRouter></QueryClientProvider>);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.prospects.mockResolvedValue({ data: [prospect], error: null });
  mocks.dial.mockReturnValue(true);
});


describe("Licensed inbox call clearance", () => {
  it("keeps the displayed phone out of the dialer when clearance is denied", async () => {
    mocks.authorize.mockResolvedValue({ data: null, error: { message: "Calling is blocked" } });
    mount();
    const button = await screen.findByRole("button", { name: /Call Jordan Fixture at/ });
    expect(button.closest("a")).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(mocks.authorize).toHaveBeenCalledOnce());
    await waitFor(() => expect(button).toBeEnabled());
    expect(mocks.dial).not.toHaveBeenCalled();
  });
  it("opens the approved phone only after the server responds", async () => {
    let approve!: () => void;
    mocks.authorize.mockReturnValue(new Promise(resolve => {
      approve = () => resolve({ data: { ok: true }, error: null });
    }));
    mount();
    fireEvent.click(await screen.findByRole("button", { name: /Call Jordan Fixture at/ }));
    await waitFor(() => expect(mocks.authorize).toHaveBeenCalledOnce());
    expect(mocks.dial).not.toHaveBeenCalled();
    approve();
    await waitFor(() => expect(mocks.dial).toHaveBeenCalledWith("6025550101"));
    expect(mocks.dial).toHaveBeenCalledOnce();
  });
});
