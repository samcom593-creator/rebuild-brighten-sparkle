import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const rpc = vi.fn();
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: (...a: unknown[]) => rpc(...a) } }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { LeadScoreboard } from "@/components/leads/LeadScoreboard";
import { AGENT_CLOUD_PRIMARY_NAV, flattenAgentCloudNav } from "@/components/layout/agentCloudNavigation";

const score = (o: Record<string, unknown>) => ({
  user_id: "u", name: "x", handed: 0, live: 0, unworked: 0, worked: 0, stale_unworked: 0, sales: 0, last_sale_at: null,
  worked_since: 0, leads_per_sale: null, last_removed_at: null, last_removed_kind: null, last_removed_reason: null,
  exempt: false, waste_limit: 200, verdict: "ok", ...o,
});
const BOARD = [
  score({ user_id: "u-zach", name: "Zach", handed: 2752, live: 1631, unworked: 783, worked: 848, sales: 2, sales_ours: 2, sales_pack: 2, sales_outside: 0, leads_per_sale: 1376, worked_since: 523, verdict: "waste" }),
  score({ user_id: "u-edwin", name: "Edwin", handed: 816, live: 370, unworked: 235, worked: 135, sales: 26, sales_ours: 6, sales_pack: 1, sales_outside: 20, leads_per_sale: 136, worked_since: 92, verdict: "outside" }),
  score({ user_id: "u-sam", name: "Samuel", handed: 1275, live: 747, unworked: 568, stale_unworked: 368, worked_since: 179, verdict: "close" }),
  score({ user_id: "u-darin", name: "Darin", handed: 340, verdict: "removed", last_removed_kind: "rule", last_removed_reason: "279 leads worked since the last sale, no sale" }),
  score({ user_id: "u-aisha", name: "Aisha", handed: 1748, live: 300, sales: 8, sales_ours: 5, sales_outside: 3, leads_per_sale: 350, exempt: true, verdict: "ok" }),
];
const show = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><LeadScoreboard /></QueryClientProvider>,
);

describe("LeadScoreboard", () => {
  beforeEach(() => {
    rpc.mockReset();
    rpc.mockImplementation((fn: string) => Promise.resolve(
      fn === "lead_scoreboard" ? { data: BOARD, error: null } : { data: { leads_returned: 1631 }, error: null }));
  });

  it("compares assigned leads with posted sales and explains a fresh-lead pause", async () => {
    show();
    expect(await screen.findByText("Zach")).toBeInTheDocument();
    expect(screen.getByText("2,752 leads, 2 sales from our leads, one per 1,376 leads")).toBeInTheDocument();
    expect(screen.getByText(/previously opened numbers available for follow-up/)).toBeInTheDocument();
    expect(screen.getByText("High use of assigned leads")).toBeInTheDocument();
    expect(screen.getByText("1,275 leads, no sales from our leads")).toBeInTheDocument();
    expect(screen.getByText("368 untouched for 3 days or more")).toBeInTheDocument();
    expect(screen.getByText(/Removed by the rule/)).toBeInTheDocument();
  });

  it("splits sales from our leads and sales from outside leads, and flags who sells outside while holding ours", async () => {
    show();
    expect(await screen.findByText("Edwin")).toBeInTheDocument();
    expect(screen.getByText("Selling outside leads")).toBeInTheDocument();
    expect(screen.getByText("816 leads, 6 sales from our leads, one per 136 leads")).toBeInTheDocument();
    expect(screen.getByText("20 from outside leads")).toBeInTheDocument();
    // Everyone holding leads: Zach 2 + Edwin 6 + Aisha 5 from ours, Edwin 20 + Aisha 3 from outside.
    expect(screen.getByTestId("outside-summary")).toHaveTextContent("posted 23 sales from outside leads and 13 from ours");
    expect(screen.getByText(/A matched sale or completed referral counts as a return/)).toBeInTheDocument();
  });

  it("still reads a board from before the split", async () => {
    rpc.mockImplementation(() => Promise.resolve({ data: [score({ user_id: "u-old", name: "Old", handed: 400, live: 100, sales: 2, leads_per_sale: 200, verdict: "close" })], error: null }));
    show();
    expect(await screen.findByText("400 leads, 2 sales from our leads, one per 200 leads")).toBeInTheDocument();
    expect(screen.queryByTestId("outside-summary")).not.toBeInTheDocument();
  });

  it("shows only people who need a look until asked for everyone", async () => {
    show();
    await screen.findByText("Zach");
    expect(screen.getAllByTestId("score-row")).toHaveLength(4);
    expect(screen.queryByText("Aisha")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show everyone (5)" }));
    expect(screen.getAllByTestId("score-row")).toHaveLength(5);
    expect(screen.getByText("exempt from the rule")).toBeInTheDocument();
  });

  it("removes every lead from one agent only after a second tap", async () => {
    show();
    fireEvent.click(await screen.findByRole("button", { name: /Remove all 1,631 leads/ }));
    expect(rpc).not.toHaveBeenCalledWith("lead_remove_all", expect.anything());
    fireEvent.click(screen.getByRole("button", { name: "Yes, remove all 1,631" }));
    await waitFor(() => expect(rpc).toHaveBeenCalledWith("lead_remove_all", { p_user: "u-zach", p_reason: null }));
  });

  it("offers no removal for someone with nothing to remove or who is exempt", async () => {
    show();
    await screen.findByText("Zach");
    fireEvent.click(screen.getByRole("button", { name: "Show everyone (5)" }));
    expect(screen.getAllByRole("button", { name: /Remove all/ })).toHaveLength(3);
  });
});

describe("navigation", () => {
  it("no longer lists Policy retention", () => {
    const links = flattenAgentCloudNav(AGENT_CLOUD_PRIMARY_NAV);
    expect(links.some((link) => link.label === "Policy retention" || link.href === "/dashboard/retention")).toBe(false);
    expect(links.some((link) => link.href === "/dashboard/finances")).toBe(true);
  });
});
