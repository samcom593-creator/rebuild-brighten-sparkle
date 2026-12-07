import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { useOwnerDailyRoster, type DailyRoster } from "@/hooks/useOwnerDailyRoster";
import { OwnerDailyRoster } from "@/components/dashboard/OwnerDailyRoster";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));

const today = "2026-12-01";
const hire = (index: number, hire_day: string, licensed: boolean): DailyRoster["hires"][number] => ({
  agent_id: `hire-${index}`, name: `Hire ${index}`, hire_day, licensed, active: true,
  account_state: "complete", has_starter_leads: index === 1,
});
const producers = Array.from({ length: 12 }, (_, i) => ({
  agent_id: `agent-${i}`, name: `Producer ${i}`, deals_today: i < 2 ? 2 : i === 2 ? 1 : 0, last_deal: "2026-11-30",
}));

function renderRoster(hires: DailyRoster["hires"]) {
  const data: DailyRoster = { today, deals_goal: 2, hires_goal: 2, production_degraded: false, hires, producers };
  rpc.mockReturnValue({ abortSignal: async () => ({ data, error: null }) });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  function RosterView() {
    const query = useOwnerDailyRoster(today, "owner");
    return <OwnerDailyRoster query={query} />;
  }
  render(<MemoryRouter><QueryClientProvider client={client}><RosterView /></QueryClientProvider></MemoryRouter>);
}

describe("OwnerDailyRoster", () => {
  it("recovers from one database timeout without a manual retry", async () => {
    rpc.mockReturnValueOnce({ abortSignal: async () => ({
      data: null, error: { code: "57014", message: "canceling statement due to statement timeout" },
    }) });
    renderRoster([]);
    expect(await screen.findByRole("list", { name: "All active producers from the last 30 days" }, { timeout: 2500 })).toBeInTheDocument();
  });
  it("shows all recent producers and keeps the seven-day licensed list visible at zero hires today", async () => {
    renderRoster(Array.from({ length: 10 }, (_, i) => hire(i, "2026-11-29", true)));
    const producerList = await screen.findByRole("list", { name: "All active producers from the last 30 days" });
    expect(within(producerList).getAllByRole("listitem")).toHaveLength(12);
    expect(within(producerList).getByRole("link", { name: "Producer 11" }).parentElement).toHaveTextContent("0 / 2");
    expect(within(producerList).getByRole("meter", { name: "Producer 2 posted deals" })).toHaveAttribute("aria-valuetext", "1 of 2");
    expect(screen.getByText("2 at goal · 2 deals each")).toBeInTheDocument();
    expect(screen.getByText("New agents today · 0")).toBeInTheDocument();
    expect(screen.getByText("Licensed hires in the last 7 days · 10")).toBeInTheDocument();
    expect(within(screen.getByRole("list", { name: "All licensed hires in the last seven days" })).getAllByRole("listitem")).toHaveLength(10);
  });

  it("shows all of today's hires with licensing and starter lead status", async () => {
    renderRoster([hire(0, today, false), hire(1, today, true), hire(2, today, true)]);
    const todayList = await screen.findByRole("list", { name: "All confirmed hires today" });
    expect(within(todayList).getAllByRole("listitem")).toHaveLength(3);
    expect(within(todayList).getByText(/License pending/)).toBeInTheDocument();
    expect(within(todayList).getByText(/Starter leads granted/)).toBeInTheDocument();
    expect(within(todayList).getByText(/Starter lead grant pending/)).toBeInTheDocument();
    expect(screen.getByText("2 / 2 licensed hires")).toBeInTheDocument();
  });
});
