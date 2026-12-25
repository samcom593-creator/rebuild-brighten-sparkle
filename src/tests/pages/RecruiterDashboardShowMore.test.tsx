import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The recruiter cockpit drew every lead at once, about ten controls per row (about 10,000 controls on the full
// list). It now draws 100 rows and adds 100 per "Show more" tap, on the phone list and the desktop table alike.

const env = vi.hoisted(() => ({ mobile: false, leads: [] as Array<Record<string, unknown>> }));

vi.mock("@/hooks/useAuth", () => ({
  useAuth: () => ({ user: { id: "synthetic-recruiter" }, isAdmin: false, isManager: true, effectiveMode: "manager" }),
}));
vi.mock("@/hooks/useSoundEffects", () => ({ useSoundEffects: () => ({ playSound: vi.fn() }) }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => env.mobile }));
vi.mock("@/components/dashboard/QuickEmailMenu", () => ({ QuickEmailMenu: () => null }));
vi.mock("@/components/dashboard/QuickAssignMenu", () => ({ QuickAssignMenu: () => null }));
vi.mock("@/components/callcenter/ResendLicensingButton", () => ({ ResendLicensingButton: () => null }));
vi.mock("@/components/recruiter/LeadDetailSheet", () => ({ LeadDetailSheet: () => null }));
vi.mock("@/components/recruiter/ActivityTimeline", () => ({ ActivityTimeline: () => null }));
vi.mock("@/components/dashboard/InterviewScheduler", () => ({ InterviewScheduler: () => null }));
vi.mock("@/components/dashboard/InterviewRecorder", () => ({ InterviewRecorder: () => null }));
vi.mock("@/components/dashboard/LicenseProgressSelector", () => ({ LicenseProgressSelector: () => null }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: (table: string) => {
      const query: Record<string, unknown> = {};
      for (const method of ["select", "eq", "is", "in", "order", "limit"]) query[method] = () => query;
      query.maybeSingle = () => Promise.resolve({ data: { id: "synthetic-agent" }, error: null });
      query.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: table === "applications" ? env.leads : [], error: null }).then(resolve);
      return query;
    },
    functions: { invoke: vi.fn() },
  },
}));

import RecruiterDashboard from "@/pages/RecruiterDashboard";
import { TooltipProvider } from "@/components/ui/tooltip";

function lead(index: number) {
  return {
    id: `synthetic-lead-${index}`, first_name: "Synthetic", last_name: `Lead ${index}`,
    email: `synthetic-${index}@example.test`, phone: null, city: null, state: null,
    created_at: new Date(Date.UTC(2026, 10, 1) - index * 60_000).toISOString(),
    last_contacted_at: null, contacted_at: null, license_status: "unlicensed", license_progress: "unlicensed",
    test_scheduled_date: null, notes: null, assigned_agent_id: null, referral_source: null,
    instagram_handle: null, lead_score: null,
  };
}

const clients: QueryClient[] = [];
function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(client);
  return render(
    <QueryClientProvider client={client}><TooltipProvider><MemoryRouter><RecruiterDashboard /></MemoryRouter></TooltipProvider></QueryClientProvider>,
  );
}
const tableRows = () => within(screen.getByRole("table")).getAllByRole("row").length - 1;

beforeEach(() => {
  env.mobile = false;
  env.leads = Array.from({ length: 250 }, (_, i) => lead(i + 1));
});
afterEach(() => {
  for (const client of clients.splice(0)) client.clear();
});

describe("Recruiter cockpit draws leads 100 at a time", () => {
  it("shows 100 table rows, then 100 more per tap, then all", async () => {
    renderPage();
    await waitFor(() => expect(tableRows()).toBe(100));
    expect(screen.getByText("Showing 100 of 250 leads")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show 100 more" }));
    await waitFor(() => expect(tableRows()).toBe(200));

    fireEvent.click(screen.getByRole("button", { name: "Show 50 more" }));
    await waitFor(() => expect(tableRows()).toBe(250));
    expect(screen.queryByTestId("recruiter-show-more")).not.toBeInTheDocument();
  }, 20_000); // draws 100 to 200 rows in jsdom; a loaded CI runner needs more than the 5 s default

  it("caps the phone card list the same way", async () => {
    env.mobile = true;
    renderPage();
    await waitFor(() => expect(screen.getByText("Showing 100 of 250 leads")).toBeInTheDocument());
    expect(screen.queryByText("Synthetic Lead 100")).toBeInTheDocument();
    expect(screen.queryByText("Synthetic Lead 101")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Show 100 more" }));
    await waitFor(() => expect(screen.queryByText("Synthetic Lead 101")).toBeInTheDocument());
  }, 20_000); // draws 100 to 200 rows in jsdom; a loaded CI runner needs more than the 5 s default

  it("draws no button when the list fits", async () => {
    env.leads = Array.from({ length: 40 }, (_, i) => lead(i + 1));
    renderPage();
    await waitFor(() => expect(tableRows()).toBe(40));
    expect(screen.queryByTestId("recruiter-show-more")).not.toBeInTheDocument();
  });
});
