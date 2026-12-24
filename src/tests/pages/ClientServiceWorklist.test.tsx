import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import ClientServiceWorklist from "@/pages/ClientServiceWorklist";

const { invoke, lookupDeals } = vi.hoisted(() => ({ invoke: vi.fn(), lookupDeals: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: { functions: { invoke }, from: () => ({ select: () => ({ in: lookupDeals }) }) },
}));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "producer" } }) }));

describe("Client Service Worklist", () => {
  it("separates appointments from overdue work and links a carrier case to its posted deal", async () => {
    lookupDeals.mockResolvedValue({ data: [{ id: "posted-42", source: "agent_link", external_deal_id: "abc" }], error: null });
    const base = { intent: "policy", status: "open", evidence_at: null, due_at: "2000-01-01T00:00:00Z" };
    invoke.mockResolvedValue({ data: {
      ok: true, deals: [], outcomes: {},
      cases: [
        { ...base, id: "callback", first_name: "Booked client", source: "callback", booking: { scheduled_at: "2090-01-01T00:00:00Z" } },
        { ...base, id: "deal", first_name: "Carrier client", source: "deal", deal_id: "posted-42" },
      ],
    }, error: null });
    render(<MemoryRouter><QueryClientProvider client={new QueryClient()}>
      <ClientServiceWorklist />
    </QueryClientProvider></MemoryRouter>);

    expect(await screen.findByRole("link", { name: "Open posted deal" })).toHaveAttribute("href", "/dashboard/production?deal=900150983cd24fb0d6963f7d28e17f72");
    fireEvent.click(screen.getByRole("button", { name: /Due now/i }));
    expect(screen.getByText("Carrier client")).toBeVisible();
    expect(screen.queryByText("Booked client")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Upcoming bookings/i }));
    expect(screen.getByText("Booked client")).toBeVisible();
    expect(screen.queryByText("Carrier client")).toBeNull();
  });

  it("records a call outcome in one tap, and never calls a deal case fixed before the carrier does", async () => {
    lookupDeals.mockResolvedValue({ data: [], error: null });
    const base = { intent: "policy", status: "open", evidence_at: null, due_at: "2000-01-01T00:00:00Z", booking: null };
    invoke.mockReset();
    invoke.mockResolvedValue({ data: {
      ok: true, deals: [], outcomes: {},
      cases: [
        { ...base, id: "11111111-1111-4111-8111-111111111111", first_name: "Deal client", source: "deal", deal_id: null },
        { ...base, id: "22222222-2222-4222-8222-222222222222", first_name: "Callback client", source: "callback", deal_id: null },
      ],
    }, error: null });
    render(<MemoryRouter><QueryClientProvider client={new QueryClient()}>
      <ClientServiceWorklist />
    </QueryClientProvider></MemoryRouter>);

    const dealRow = within(await screen.findByRole("group", { name: "After the call: Deal client" }));
    fireEvent.click(dealRow.getByRole("button", { name: "No answer" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("client-service", { body: expect.objectContaining({
      action: "update", id: "11111111-1111-4111-8111-111111111111", status: "open", evidence: "Called, no answer.",
    }) }));
    const sent = invoke.mock.calls.find(([, options]) => options.body.action === "update")![1].body;
    expect(Date.parse(sent.due_at)).toBeGreaterThan(Date.now() + 23 * 3_600_000);

    fireEvent.click(within(await screen.findByRole("group", { name: "After the call: Deal client" })).getByRole("button", { name: "Fixed" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("client-service", { body: expect.objectContaining({ status: "waiting_carrier" }) }));
    fireEvent.click(within(await screen.findByRole("group", { name: "After the call: Callback client" })).getByRole("button", { name: "Fixed" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("client-service", { body: expect.objectContaining({
      id: "22222222-2222-4222-8222-222222222222", status: "resolved", evidence: "Handled on the call.",
    }) }));
    fireEvent.click(within(await screen.findByRole("group", { name: "After the call: Callback client" })).getByRole("button", { name: "Reached" }));
    await waitFor(() => expect(invoke).toHaveBeenCalledWith("client-service", { body: expect.objectContaining({
      status: "waiting_client", evidence: "Reached the client by phone.",
    }) }));
  });

  it("keeps asking for the carrier check after a one-tap call note, until a real check is typed", async () => {
    lookupDeals.mockResolvedValue({ data: [], error: null });
    const base = { intent: "policy", source: "deal", status: "open", deal_id: null, evidence_at: "2026-12-24T00:00:00Z", due_at: "2999-01-01T00:00:00Z", booking: null };
    invoke.mockReset();
    invoke.mockResolvedValue({ data: {
      ok: true, deals: [], outcomes: {},
      cases: [
        { ...base, id: "1", first_name: "No answer client", evidence: "Called, no answer." },
        { ...base, id: "2", first_name: "Reached client", evidence: "Reached the client by phone." },
        { ...base, id: "3", first_name: "Fixed client", evidence: "Client fixed it on the call. Waiting on the carrier to confirm." },
        { ...base, id: "4", first_name: "Checked client", evidence: "Carrier says the draft is set for Jan 3." },
      ],
    }, error: null });
    render(<MemoryRouter><QueryClientProvider client={new QueryClient()}>
      <ClientServiceWorklist />
    </QueryClientProvider></MemoryRouter>);

    fireEvent.click(await screen.findByRole("button", { name: /Verify with carrier/ }));
    expect(screen.getAllByRole("button", { name: "Record carrier check" })).toHaveLength(3);
    expect(screen.queryByText("Checked client")).toBeNull();
  });
});
