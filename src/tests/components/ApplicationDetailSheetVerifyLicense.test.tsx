import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { isAdmin: true },
  load: vi.fn(),
  readBack: vi.fn(),
  verify: vi.fn(),
  refresh: vi.fn(),
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string, args?: Record<string, unknown>) =>
      fn === "fn_record_recruit_license_verification"
        ? mocks.verify(args)
        : Promise.resolve({ data: null, error: { message: `unexpected rpc ${fn}` } }),
    from: () => {
      let columns = "*";
      const query = {
        select: (value: string) => { columns = value; return query; },
        eq: () => query, order: () => query, limit: () => query,
        // The sheet loads the whole row; the action reads back only the two verification columns.
        maybeSingle: () => (columns === "*" ? mocks.load() : mocks.readBack()),
      };
      return query;
    },
  },
}));
vi.mock("@/lib/logLeadActivity", () => ({ logLeadActivity: vi.fn() }));
vi.mock("@/components/dashboard/LicensingDelegateSection", () => ({ LicensingDelegateSection: () => null }));
vi.mock("@/components/dashboard/CallTranscriptsSection", () => ({ CallTranscriptsSection: () => null }));
vi.mock("@/components/crm/LeadInsightsPanel", () => ({ LeadInsightsPanel: () => null }));
vi.mock("@/components/dashboard/CandidateGoalsNotesPanel", () => ({ CandidateGoalsNotesPanel: () => null }));

import { ApplicationDetailSheet } from "@/components/dashboard/ApplicationDetailSheet";

const person = {
  id: "app-1", first_name: "Jordan", last_name: "Fixture", email: "jordan@example.test",
  created_at: "2026-10-01T12:00:00Z", status: "new", license_status: "licensed", nipr_number: "1234567",
  nipr_verified: false, nipr_verified_at: null,
};
const verifiedPerson = { ...person, nipr_verified: true, nipr_verified_at: "2026-11-30T12:00:00Z" };

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ApplicationDetailSheet open applicationId={person.id} onOpenChange={vi.fn()} onRefresh={mocks.refresh} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.auth.isAdmin = true;
  mocks.load.mockResolvedValue({ data: person, error: null });
  mocks.verify.mockResolvedValue({ data: null, error: null });
  mocks.readBack.mockResolvedValue({ data: { nipr_verified: true, nipr_verified_at: "2026-11-30T12:00:00Z" }, error: null });
});

describe("Applicant sheet: Verify license", () => {
  it("offers an admin the action on a licensed applicant with an NPN", async () => {
    mount();
    expect(await screen.findByRole("button", { name: "Verify license" })).toBeEnabled();
    expect(screen.getByText("1234567")).toBeInTheDocument();
    expect(screen.queryByText(/License verified/)).not.toBeInTheDocument();
  });

  it("shows a manager the NPN with no Verify action, because the server refuses that role", async () => {
    mocks.auth.isAdmin = false;
    mount();
    expect(await screen.findByText("1234567")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(mocks.verify).not.toHaveBeenCalled();
  });

  it("shows everyone a verified license from the server row and offers nothing more to do", async () => {
    mocks.load.mockResolvedValue({ data: verifiedPerson, error: null });
    mocks.auth.isAdmin = false;
    mount();
    expect(await screen.findByText("License verified Nov 30, 2026")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
  });

  it("tells an admin, and only an admin, that a licensed applicant needs an NPN before verifying", async () => {
    mocks.load.mockResolvedValue({ data: { ...person, nipr_number: null }, error: null });
    mount();
    expect(await screen.findByText("Add the NPN to verify this license.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
  });

  it("hides the missing-NPN note from a manager", async () => {
    mocks.load.mockResolvedValue({ data: { ...person, nipr_number: null }, error: null });
    mocks.auth.isAdmin = false;
    mount();
    expect(await screen.findByRole("button", { name: /^Edit$/ })).toBeInTheDocument();
    expect(screen.queryByText("Add the NPN to verify this license.")).not.toBeInTheDocument();
  });

  it("offers nothing on an unlicensed applicant", async () => {
    mocks.load.mockResolvedValue({ data: { ...person, license_status: "unlicensed" }, error: null });
    mount();
    expect(await screen.findByText("1234567")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Verify license" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Add the NPN/)).not.toBeInTheDocument();
  });

  it("reloads the applicant from the server after a recorded verification and tells the page to refresh", async () => {
    mocks.load.mockResolvedValueOnce({ data: person, error: null }).mockResolvedValue({ data: verifiedPerson, error: null });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Verify license" }));
    fireEvent.click(await screen.findByRole("button", { name: "I checked the registry. Record it" }));

    expect(await screen.findByRole("status")).toHaveTextContent("Recorded. Galaxy shows this license verified");
    expect(mocks.verify).toHaveBeenCalledWith({ p_application_id: "app-1", p_npn: "1234567" });
    await waitFor(() => expect(mocks.load).toHaveBeenCalledTimes(2));
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(await screen.findByText("License verified Nov 30, 2026")).toBeInTheDocument();
  });

  it("shows the server error and leaves the applicant unverified", async () => {
    mocks.verify.mockResolvedValue({ data: null, error: { code: "42501", message: "Admin license verification required" } });
    mount();
    fireEvent.click(await screen.findByRole("button", { name: "Verify license" }));
    fireEvent.click(await screen.findByRole("button", { name: "I checked the registry. Record it" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("only an admin can record a license verification. Nothing was changed.");
    expect(screen.queryByText(/License verified [A-Z]/)).not.toBeInTheDocument();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
