import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { DailyStandardCard, type DailyStandard } from "@/components/dashboard/DailyStandardCard";

const board: DailyStandard = {
  today: "2026-12-01",
  label: "2 licensed hires + $14K AP every day; every producer 1 deal/day",
  goals: { ap_per_day: 14000, hires_per_day: 2, deals_per_producer: 1 },
  today_actual: { ap: 4078, deals: 3, hires: 1, producers_hit: 2 },
  mtd: {
    ap: 4078, deals: 3, hires: 1, biz_days_elapsed: 1, biz_days_remaining: 22, days_elapsed: 1,
    ap_should_be: 14000, hires_should_be: 2, ap_pace_pct: 29, hires_pace_pct: 50,
  },
  what_it_takes: {
    avg_deal: 1631, producers_needed: 9, producers_30d: 11, active_licensed: 100, silent_licensed_30d: 89,
    apps_30d: 53, interviews_30d: 36, hires_30d: 13, interviews_per_day_needed: 6, apps_per_day_needed: 9,
    interviews_today: 0, interviews_tomorrow: 1, meeting_due: 14,
  },
  producers: [
    { agent_id: "a", name: "Example Producer", deals_today: 1, deals_7d: 4, ap_mtd: 1631, last_deal: "2026-12-01" },
    { agent_id: "b", name: "Quiet Producer", deals_today: 0, deals_7d: 1, ap_mtd: 0, last_deal: "2026-11-28" },
  ],
};

const calls: string[] = [];
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    rpc: (fn: string) => {
      calls.push(fn);
      return Promise.resolve({ data: fn === "get_daily_production_targets"
        ? { per_agent_ap: 1000, target_ap: 14000, agency_baseline_producers: 14 }
        : board, error: null });
    },
  },
}));

describe("DailyStandardCard", () => {
  it("shows how many producers can cover the agency target at the daily deal goal", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><DailyStandardCard compact /></QueryClientProvider>);
    expect(await screen.findByText("9 producers posting 1 deal each at the recent average cover the agency target.")).toBeInTheDocument();
    expect(calls).not.toContain("get_daily_production_targets");
  });

  it("tints each completed unit independently and keeps unknown hires unscored", () => {
    const qc = new QueryClient();
    qc.setQueryData(["daily-standard", board.today], {
      ...board,
      goals: { ap_per_day: 16000, hires_per_day: 2, deals_per_producer: 2 },
      today_actual: { ...board.today_actual, deals: 4 },
      what_it_takes: { ...board.what_it_takes, producers_needed: 5 },
    });
    render(<QueryClientProvider client={qc}><DailyStandardCard compact today={board.today} verifiedProducers={1} /></QueryClientProvider>);
    const deals = screen.getByRole("meter", { name: "Agency posted deals" });
    const producers = screen.getByRole("meter", { name: "Producers at their deal goal" });
    expect(deals).toHaveAttribute("aria-valuemax", "10");
    expect(deals.querySelectorAll('[data-earned="true"]')).toHaveLength(4);
    expect(producers.querySelectorAll('[data-earned="true"]')).toHaveLength(1);
    expect(producers.querySelectorAll('[data-earned="false"]')).toHaveLength(4);
    expect(screen.queryByRole("meter", { name: "Confirmed licensed hires" })).toBeNull();
    expect(screen.getByText("Verifying hires")).toBeInTheDocument();
  });

  it("keeps a producer’s first posted deal visible while the second is outstanding", () => {
    const qc = new QueryClient();
    qc.setQueryData(["daily-standard", board.today], { ...board, goals: { ...board.goals, deals_per_producer: 2 } });
    render(<QueryClientProvider client={qc}><DailyStandardCard today={board.today} verifiedProducers={0} verifiedHires={0} /></QueryClientProvider>);
    expect(screen.getByText("1 today")).toBeInTheDocument();
    expect(screen.getByText(/today vs the 2-deal standard/)).toBeInTheDocument();
  });

  it("renders the three daily floors, the funnel math and the producer lines from fn_daily_standard", async () => {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={qc}><DailyStandardCard verifiedProducers={1} verifiedHires={1} /></QueryClientProvider>);
    expect(await screen.findByTestId("daily-standard")).toBeInTheDocument();
    expect(calls).toContain("fn_daily_standard");
    // Production tile: actual of goal, with the gap.
    expect(screen.getByText("14,078")).toBeInTheDocument();
    expect(screen.getByText("of 24,000 points")).toBeInTheDocument();
    expect(screen.getByText(/\$9,922 to go/)).toBeInTheDocument();
    // Hires tile reads the setting, never a literal in the component.
    expect(screen.getByText("of 2")).toBeInTheDocument();
    // Producers at 1 deal: 1 of the 2 listed producers hit it, 9 are needed.
    expect(screen.getByText("of 9")).toBeInTheDocument();
    expect(screen.getByText(/8 more producers needed today/)).toBeInTheDocument();
    // What it takes.
    expect(screen.getByText("9 producers")).toBeInTheDocument();
    expect(screen.getByText("6 interviews")).toBeInTheDocument();
    expect(screen.getByText("9 applicants")).toBeInTheDocument();
    expect(screen.getByText("14 in the meeting")).toBeInTheDocument();
    // Producer lines.
    expect(screen.getByText("Example Producer")).toBeInTheDocument();
    expect(screen.getByText("1 today")).toBeInTheDocument();
    expect(screen.getByText("0 today")).toBeInTheDocument();
  });
});
