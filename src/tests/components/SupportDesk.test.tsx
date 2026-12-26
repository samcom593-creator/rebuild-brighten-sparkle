import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SupportDesk } from "@/components/support/SupportDesk";
import { helpRequestPrefill } from "@/lib/helpRequest";

const { rpc, auth } = vi.hoisted(() => ({ rpc: vi.fn(), auth: { isAdmin: false } }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "fixture-user" }, isAdmin: auth.isAdmin }) }));
vi.mock("@/hooks/useBrand", () => ({ useBrand: () => ({ shortName: "Galaxy" }) }));

const request = {
  id: "fixture-request",
  category: "other",
  subject: "Lead pack request",
  details: "25 A leads in Arizona",
  priority: "normal",
  status: "open",
  created_at: "2026-11-30T18:00:00Z",
  updated_at: "2026-11-30T18:00:00Z",
  requester_name: "Fixture agent",
  requester_email: "fixture@example.invalid",
  resolution_note: null,
};

function showDesk(leadPackRequest = false, bugReport = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <SupportDesk leadPackRequest={leadPackRequest} bugReport={bugReport} />
    </QueryClientProvider>,
  );
}

describe("Bug report", () => {
  beforeEach(() => {
    auth.isAdmin = false;
    rpc.mockReset();
    rpc.mockResolvedValue({ data: [], error: null });
    window.sessionStorage.clear();
  });

  it("sends the person's words with the page they were on attached for them", async () => {
    window.sessionStorage.setItem("galaxy.bug-report.last-page", "/dashboard/my-leads");
    const user = userEvent.setup();
    showDesk(false, true);
    expect(screen.getByLabelText("Which page?")).toHaveValue("/dashboard/my-leads");
    expect(screen.getByRole("button", { name: "Send bug report" })).toBeDisabled();
    await user.type(screen.getByLabelText("What went wrong?"), "The call button did nothing.");
    await user.click(screen.getByRole("button", { name: "Send bug report" }));

    const [name, sent] = rpc.mock.calls.find(([called]) => called === "apex_submit_support_request")!;
    expect(name).toBe("apex_submit_support_request");
    expect(sent.p_category).toBe("website");
    expect(sent.p_priority).toBe("high");
    expect(sent.p_subject).toBe("Bug report: /dashboard/my-leads");
    expect(sent.p_details).toMatch(/^The call button did nothing\.\n/);
    expect(sent.p_details).toContain("Page: /dashboard/my-leads");
    expect(sent.p_details).toContain("Device: ");
    expect(sent.p_details).toContain("App build: ");
  });
});

describe("Lead pack support handoff", () => {
  beforeEach(() => {
    auth.isAdmin = false;
    rpc.mockReset();
    rpc.mockResolvedValue({ data: [], error: null });
  });

  it("sends pack and quantity through the tracked support queue", async () => {
    const user = userEvent.setup();
    showDesk(true);
    expect(screen.getByRole("button", { name: "Send tracked request" })).toBeDisabled();
    await user.type(screen.getByLabelText("What pack and how many leads?"), request.details);
    await user.click(screen.getByRole("button", { name: "Send tracked request" }));

    expect(rpc).toHaveBeenCalledWith("apex_submit_support_request", {
      p_category: "other",
      p_subject: request.subject,
      p_details: request.details,
      p_priority: "normal",
    });
  });

  it("saves the admin's reply on the same request", async () => {
    auth.isAdmin = true;
    const user = userEvent.setup();
    rpc.mockImplementation(async (name) => ({ data: name === "apex_support_requests" ? [request] : null, error: null }));
    showDesk();
    await user.click(await screen.findByText("Reply to requester"));
    await user.type(screen.getByLabelText("Reply visible to requester"), "The A pack is available and the team will confirm the assignment.");
    await user.click(screen.getByRole("button", { name: "Save reply" }));

    await waitFor(() => expect(rpc).toHaveBeenCalledWith("apex_update_support_request", {
      p_id: request.id,
      p_status: null,
      p_resolution_note: "The A pack is available and the team will confirm the assignment.",
    }));
  });

  it("shows the reply in the requester's own tracker", async () => {
    rpc.mockResolvedValue({ data: [{ ...request, resolution_note: "The A pack is available." }], error: null });
    showDesk(true);
    expect(await screen.findByText("The A pack is available.")).toBeInTheDocument();
    expect(screen.queryByText("Reply to requester")).toBeNull();
  });
});

describe("Help request links (MP-316)", () => {
  beforeEach(() => {
    auth.isAdmin = false;
    rpc.mockReset();
    rpc.mockResolvedValue({ data: [], error: null });
  });

  function showPrefilled(prefill: { category: string; subject: string } | null) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return render(<QueryClientProvider client={client}><SupportDesk prefill={prefill} /></QueryClientProvider>);
  }

  it("opens the form with the area and subject the link named, and sends them on the same tracked queue", async () => {
    const user = userEvent.setup();
    showPrefilled(helpRequestPrefill("quiz-reset"));
    expect(screen.getByLabelText("What do you need?")).toHaveValue("Please reset my quiz so I can retake it");
    await user.type(screen.getByLabelText("What happened?"), "Module 3, out of tries.");
    await user.click(screen.getByRole("button", { name: "Send tracked request" }));
    expect(rpc).toHaveBeenCalledWith("apex_submit_support_request", {
      p_category: "licensing_training",
      p_subject: "Please reset my quiz so I can retake it",
      p_details: "Module 3, out of tries.",
      p_priority: "normal",
    });
  });

  it("ignores an area Support Desk does not offer", async () => {
    const user = userEvent.setup();
    showPrefilled({ category: "payroll", subject: "Pay me" });
    expect(screen.getByLabelText("What do you need?")).toHaveValue("");
    await user.type(screen.getByLabelText("What do you need?"), "Something else");
    await user.type(screen.getByLabelText("What happened?"), "Details about it.");
    await user.click(screen.getByRole("button", { name: "Send tracked request" }));
    expect(rpc).toHaveBeenCalledWith("apex_submit_support_request", expect.objectContaining({ p_category: "website", p_subject: "Something else" }));
  });
});
