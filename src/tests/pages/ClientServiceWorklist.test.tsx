import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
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
});
