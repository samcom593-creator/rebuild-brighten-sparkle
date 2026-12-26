import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { OwnerReportedPendingDeals } from "@/components/leaderboard/OwnerReportedPendingDeals";

const { rpc } = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc } }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "leader" } }) }));

describe("Owner-reported pending leaderboard posts", () => {
  it("shows the producer and quoted AP separately from verified production", async () => {
    rpc.mockResolvedValue({ data: [{post_id: "pending-1", producer_name: "Example producer", reported_ap: "624", reported_on: "2026-12-22"}], error: null });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><OwnerReportedPendingDeals start="2026-12-22" end="2026-12-23" /></QueryClientProvider>);
    expect(await screen.findByText("Example producer")).toBeVisible();
    expect(screen.getByText("$624 AP")).toBeVisible();
    expect(screen.getByText("Pending carrier confirmation")).toBeVisible();
    expect(screen.getByText(/Not included in verified ranks/)).toBeVisible();
    expect(rpc).toHaveBeenCalledWith("leaderboard_owner_reported_pending_deals", {p_start: "2026-12-22", p_end: "2026-12-23"});
  });
});
