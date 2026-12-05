import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { isAdmin: true, isVa: false, isVaManager: false },
  prospects: vi.fn(),
  verify: vi.fn(),
  readBack: vi.fn(),
  toolkit: vi.fn(),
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
          : fn === "fn_record_recruit_license_verification" ? mocks.verify(args)
          : Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } }),
      from: (table: string) =>
        table === "applications" ? thenable(() => mocks.readBack())
          : table === "apex_toolkit_agents" ? thenable(() => mocks.toolkit())
          : thenable(() => Promise.resolve({ data: [], error: null })),
      functions: { invoke: vi.fn() },
      auth: { getUser: vi.fn() },
    },
  };
});

import LicensedInbox from "@/pages/LicensedInbox";

const prospect = (over: Record<string, unknown>) => ({
  id: "app-jordan", first_name: "Jordan", last_name: "Fixture", email: "jordan@example.test", phone: "6025550101",
  state: "AZ", city: "Tempe", license_status: "licensed", nipr_verified: false, npn: "1234567",
  record_status: "new", created_at: "2026-12-01T12:00:00Z", last_contacted_at: null, came_from: "applied", records: 1,
  ...over,
});
const prospects = (jordanVerified: boolean) => [
  prospect({ nipr_verified: jordanVerified }),
  prospect({ id: "app-casey", first_name: "Casey", last_name: "NoNumber", email: "casey@example.test", npn: null, created_at: "2026-11-30T12:00:00Z" }),
  prospect({ id: "app-morgan", first_name: "Morgan", last_name: "Checked", email: "morgan@example.test", npn: "7654321", nipr_verified: true, created_at: "2026-11-29T12:00:00Z" }),
];
const toolkitAgent = {
  id: "tk-taylor", first_name: "Taylor", last_name: "Added", email: "taylor@example.test", phone: "6025550102",
  npn: "5555555", pa_number: null, license_status: "licensed", status: "active", created_at: "2026-11-28T12:00:00Z",
};

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><MemoryRouter><LicensedInbox /></MemoryRouter></QueryClientProvider>);
}
const row = (name: string) => within(screen.getByText(name).closest("li") as HTMLElement);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.isAdmin = true; mocks.auth.isVa = false;
  mocks.prospects.mockImplementation(async () => ({ data: prospects(false), error: null }));
  mocks.toolkit.mockResolvedValue({ data: [toolkitAgent], error: null });
  mocks.verify.mockResolvedValue({ data: null, error: null });
  mocks.readBack.mockResolvedValue({ data: { nipr_verified: true, nipr_verified_at: "2026-12-02T22:04:00Z" }, error: null });
});

describe("Licensed inbox: Verify license", () => {
  it("offers an admin the action only where the server will accept it", async () => {
    mount();
    expect(await screen.findByText("Jordan Fixture")).toBeInTheDocument();
    expect(row("Jordan Fixture").getByRole("button", { name: "Verify license" })).toBeEnabled();
    // A legacy badge can coexist with a missing handoff receipt.
    expect(row("Morgan Checked").getByRole("button", { name: "Record registry check" })).toBeInTheDocument();
    expect(row("Casey NoNumber").queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(row("Morgan Checked").queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(row("Taylor Added").queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Verify license" })).toHaveLength(1);
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("shows a VA the same call queue with no Verify action, because the server refuses that role", async () => {
    mocks.auth.isAdmin = false; mocks.auth.isVa = true;
    mount();
    expect(await screen.findByText("Jordan Fixture")).toBeInTheDocument();
    expect(row("Jordan Fixture").getByRole("button", { name: "Hired" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("shows the server error, leaves the person self-reported and does not refetch a list that did not change", async () => {
    mocks.verify.mockResolvedValue({ data: null, error: { code: "22023", message: "The licensed application and NPN must match" } });
    mount();
    await screen.findByText("Jordan Fixture");
    fireEvent.click(row("Jordan Fixture").getByRole("button", { name: "Verify license" }));
    fireEvent.click(await screen.findByRole("button", { name: "I checked the registry. Record it" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("NPN 1234567 is not saved on this exact application");
    expect(mocks.verify).toHaveBeenCalledWith({ p_application_id: "app-jordan", p_npn: "1234567" });
    expect(row("Jordan Fixture").getByText("Self-reported")).toBeInTheDocument();
    expect(row("Jordan Fixture").queryByText("Licensed ✓")).not.toBeInTheDocument();
    expect(screen.getAllByText("Licensed ✓")).toHaveLength(1);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(mocks.prospects).toHaveBeenCalledTimes(1);
    expect(mocks.readBack).not.toHaveBeenCalled();
  });

  it("flips the badge only from the list the server returns after a recorded verification", async () => {
    mocks.prospects
      .mockImplementationOnce(async () => ({ data: prospects(false), error: null }))
      .mockImplementation(async () => ({ data: prospects(true), error: null }));
    mount();
    await screen.findByText("Jordan Fixture");
    expect(row("Jordan Fixture").getByText("Self-reported")).toBeInTheDocument();
    fireEvent.click(row("Jordan Fixture").getByRole("button", { name: "Verify license" }));
    fireEvent.click(await screen.findByRole("button", { name: "I checked the registry. Record it" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Recorded. Galaxy shows this license verified");
    await waitFor(() => expect(mocks.prospects).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(row("Jordan Fixture").getByText("Licensed ✓")).toBeInTheDocument());
    expect(row("Jordan Fixture").queryByText("Self-reported")).not.toBeInTheDocument();
    expect(row("Jordan Fixture").queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(mocks.verify).toHaveBeenCalledTimes(1);
    // The receipt survives the refetch that removed the button.
    expect(screen.getByRole("status")).toHaveTextContent("Recorded.");
  });

  it("keeps the badge self-reported when the refetched list still says so, whatever the click returned", async () => {
    mount();
    await screen.findByText("Jordan Fixture");
    fireEvent.click(row("Jordan Fixture").getByRole("button", { name: "Verify license" }));
    fireEvent.click(await screen.findByRole("button", { name: "I checked the registry. Record it" }));
    await screen.findByRole("status");
    await waitFor(() => expect(mocks.prospects).toHaveBeenCalledTimes(2));
    expect(row("Jordan Fixture").getByText("Self-reported")).toBeInTheDocument();
  });
});
