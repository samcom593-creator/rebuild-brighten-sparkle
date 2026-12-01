import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { DailyProductionSpotlight } from "@/components/celebrations/DailyProductionSpotlight";
import DailyCloserIntro from "@/components/celebrations/DailyCloserIntro";

const fixture = vi.hoisted(() => ({
  rpc: vi.fn(),
  day: "2026-12-01",
  user: { id: "closer-intro-user" },
}));

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: fixture.user, isLoading: false, effectiveMode: "agent" }) }));
vi.mock("@/hooks/useRolePreview", () => ({ useRolePreview: () => ({ isPreviewing: false }) }));
vi.mock("@/hooks/useBusinessToday", () => ({ useBusinessToday: () => fixture.day }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: fixture.rpc } }));

function payload(end: string) {
  return {
    access: "team",
    window_start: "2026-11-30",
    window_end: end,
    month_start: "2026-11-01",
    month_end: "2026-12-01",
    minimum: 0,
    rows: ["Riley", "Avery", "Morgan", "Blair", "Taylor"].map((name, index) => ({
      agent_key: name, name, rank: index + 1, ap: 1800 - index * 100, deals: 2, month_ap: 1800 - index * 100,
    })),
  };
}

function mount(withPoster = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{withPoster ? <DailyProductionSpotlight fallback={<DailyCloserIntro />} /> : <DailyCloserIntro />}</QueryClientProvider>);
}

it("shows four real producers from the previous Phoenix day and plays once per account and day", async () => {
  fixture.rpc.mockResolvedValue({ data: payload("2026-12-01"), error: null });
  const first = mount();
  expect(await screen.findByText("Riley")).toBeVisible();
  expect(screen.getByText("Blair")).toBeVisible();
  expect(screen.queryByText("Taylor")).not.toBeInTheDocument();
  expect(fixture.rpc).toHaveBeenCalledWith("leaderboard_team_board", { p_start: "2026-11-30", p_end: "2026-12-01" });
  fireEvent.click(screen.getByRole("button", { name: "Skip producer intro" }));
  expect(screen.queryByText("Riley")).not.toBeInTheDocument();
  first.unmount();

  const second = mount();
  expect(screen.queryByText("Riley")).not.toBeInTheDocument();
  expect(fixture.rpc).toHaveBeenCalledTimes(1);
  second.unmount();

  fixture.day = "2026-12-02";
  fixture.rpc.mockResolvedValue({ data: payload("2026-12-02"), error: null });
  mount();
  await waitFor(() => expect(fixture.rpc).toHaveBeenLastCalledWith("leaderboard_team_board", {
    p_start: "2026-12-01", p_end: "2026-12-02",
  }));
  expect(await screen.findByText("Riley")).toBeVisible();
});

it("uses the dated poster first and leaves the recap unopened when production is available", async () => {
  fixture.rpc.mockClear();
  fixture.day = "2026-12-03";
  fixture.rpc.mockImplementation((name: string) => Promise.resolve({
    data: name === "get_daily_production_spotlight"
      ? { show_on: "2026-12-03", day: "2026-12-01", producer: { id: "avery", name: "Avery", ap: 1800, deals: 2, photo_url: null } }
      : payload("2026-12-03"),
    error: null,
  }));
  mount(true);
  expect(await screen.findByRole("dialog", { name: "Top Producer" })).toBeVisible();
  expect(screen.getByText(/December 1/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Skip producer intro" })).not.toBeInTheDocument();
  expect(fixture.rpc.mock.calls.map(([name]) => name)).toEqual(["get_daily_production_spotlight"]);
});
