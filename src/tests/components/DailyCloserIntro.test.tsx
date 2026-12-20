import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { DailyProductionSpotlight } from "@/components/celebrations/DailyProductionSpotlight";
import DailyCloserIntro from "@/components/celebrations/DailyCloserIntro";
import { SPOTLIGHT_REVEAL_HOLD_MS } from "@/components/celebrations/ProductionSpotlightSequence";

// The recap asks for two things: the ranked rows and the team number the leaderboard shows for that day.
const answers = (day: string, scope = "agency") => (name: string) => Promise.resolve(name === "galaxy_recognition_total"
  ? { data: { amount: 26453, deals: 9, scope }, error: null }
  : { data: payload(day), error: null });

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

it("shows every real producer from the previous Phoenix day and plays once per account and day", async () => {
  fixture.rpc.mockImplementation(answers("2026-12-01"));
  const first = mount();
  expect(await screen.findByText("Riley")).toBeVisible();
  expect(screen.getByText("Blair")).toBeVisible();
  expect(screen.getByText("Taylor")).toBeVisible();
  expect(fixture.rpc).toHaveBeenCalledWith("leaderboard_team_board", { p_start: "2026-11-30", p_end: "2026-12-01" });
  // The headline is the team number from the server under the shared label, not a sum of the rows.
  expect(screen.getByLabelText(/^Team production \$26,453, 9 deals/)).toBeVisible();
  expect(fixture.rpc).toHaveBeenCalledWith("galaxy_recognition_total", { p_start: "2026-11-30", p_end: "2026-12-01" });
  // The top producer cannot be skipped: Close does nothing until the reveal has been on screen.
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.getByText("Riley")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Show top producer" }));
  expect(screen.getByRole("dialog", { name: "Top Producer" })).toBeVisible();
  await act(async () => { await new Promise(resolve => setTimeout(resolve, SPOTLIGHT_REVEAL_HOLD_MS + 60)); });
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByText("Riley")).not.toBeInTheDocument();
  first.unmount();

  const second = mount();
  expect(screen.queryByText("Riley")).not.toBeInTheDocument();
  expect(fixture.rpc).toHaveBeenCalledTimes(2);
  second.unmount();

  fixture.day = "2026-12-02";
  fixture.rpc.mockImplementation(answers("2026-12-02"));
  mount();
  await waitFor(() => expect(fixture.rpc).toHaveBeenCalledWith("leaderboard_team_board", {
    p_start: "2026-12-01", p_end: "2026-12-02",
  }));
  expect(await screen.findByText("Riley")).toBeVisible();
});

it("never shows an agent the team total when the server answers with their own hierarchy", async () => {
  fixture.rpc.mockClear();
  fixture.user = { id: "closer-intro-team-viewer" };
  fixture.day = "2026-12-05";
  fixture.rpc.mockImplementation(answers("2026-12-05", "team"));
  const view = mount();
  expect(await screen.findByText("Riley")).toBeVisible();
  expect(screen.queryByLabelText(/^Team production/)).toBeNull();
  view.unmount();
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
