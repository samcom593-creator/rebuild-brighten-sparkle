import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ProductionSpotlightSequence, SPOTLIGHT_REVEAL_HOLD_MS } from "@/components/celebrations/ProductionSpotlightSequence";
import { DailyProductionSpotlight } from "@/components/celebrations/DailyProductionSpotlight";

const context = vi.hoisted(() => ({ day: "2026-12-02", userId: "spotlight-agent", calls: 0, available: true }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: context.userId } }) }));
vi.mock("@/hooks/useBusinessToday", () => ({ useBusinessToday: () => context.day }));
vi.mock("@/lib/looseSupabase", () => ({
  looseSupabase: { rpc: () => {
    context.calls++;
    return Promise.resolve({ error: null, data: context.available ? {
      show_on: context.day, day: "2026-12-01", producer: { id: "producer", name: "Verified Producer", ap: 8500, deals: 3, photo_url: null },
    } : null });
  } },
}));

function openSpotlight(fallback?: string) {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cache}><DailyProductionSpotlight fallback={fallback} /></QueryClientProvider>);
}

describe("daily production spotlight", () => {
  it("keeps the first visible visit open until dismissed and remembers dismissal", async () => {
    const timeout = vi.spyOn(window, "setTimeout");
    const view = openSpotlight();
    expect(await screen.findByRole("dialog", { name: "Top Producer" })).toBeInTheDocument();
    expect(screen.getByText("$8,500")).toBeInTheDocument();
    const expiry = timeout.mock.calls.find(([, delay]) => delay === 3000);
    expect(expiry).toBeUndefined();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, SPOTLIGHT_REVEAL_HOLD_MS + 60)); });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view.unmount();
    const calls = context.calls;
    const second = openSpotlight();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(context.calls).toBe(calls);
    second.unmount();
    timeout.mockRestore();
  });

  it("shows the full team board first, then the top producer after ten seconds", () => {
    vi.useFakeTimers();
    try {
      const leaders = Array.from({ length: 9 }, (_, i) => ({ id: String(i), name: "Producer " + (i + 1), ap: 9000 - i * 1000, deals: 9 - i }));
      const close = vi.fn();
      render(<ProductionSpotlightSequence result={{ day: "2026-11-30", producer: { ...leaders[0], photo_url: null }, leaders, team_total: 55000, team_deals: 45 }} onClose={close} />);
      expect(screen.getByRole("dialog", { name: "Production leaderboard" })).toBeVisible();
      // The headline is the server's team number under the one shared label; the browser never adds rows up.
      expect(screen.getByText("Team production")).toBeVisible();
      expect(screen.getByLabelText("Team production $55,000, 45 deals from 9 producers")).toBeVisible();
      expect(screen.queryByText("Full team")).toBeNull();
      // Nobody skips the top producer: closing and Escape do nothing while the board is up.
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
      expect(close).not.toHaveBeenCalled();
      expect(screen.getByRole("dialog", { name: "Production leaderboard" })).toBeVisible();
      expect(screen.getByText("45 deals · 9 producers")).toBeVisible();
      expect(screen.getByText("Producer 5")).toBeVisible();
      expect(screen.getByText("Producer 9")).toBeVisible();
      act(() => vi.advanceTimersByTime(9_999));
      expect(screen.getByRole("dialog", { name: "Production leaderboard" })).toBeVisible();
      act(() => vi.advanceTimersByTime(1));
      expect(screen.getByRole("dialog", { name: "Top Producer" })).toBeVisible();
      expect(screen.queryByText("Producer 9")).toBeNull();
      // The reveal has to be on screen for a moment before the window can close.
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(close).not.toHaveBeenCalled();
      // Going back holds the board: no second auto-advance.
      fireEvent.click(screen.getByRole("button", { name: "View leaderboard" }));
      act(() => vi.advanceTimersByTime(60_000));
      expect(screen.getByRole("dialog", { name: "Production leaderboard" })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Show top producer" }));
      expect(screen.getByRole("dialog", { name: "Top Producer" })).toBeVisible();
      act(() => vi.advanceTimersByTime(60_000));
      expect(close).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Close" }));
      expect(close).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("uses the backup recap only when verified poster data is unavailable", async () => {
    context.day = "2026-12-04";
    context.available = false;
    openSpotlight("Backup recap");
    expect(await screen.findByText("Backup recap")).toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    context.available = true;
  });

  it("shows again on a new Phoenix day and closes only after the top producer has been shown", async () => {
    context.day = "2026-12-03";
    openSpotlight();
    expect(await screen.findByRole("dialog", { name: "Top Producer" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("dialog", { name: "Top Producer" })).toBeInTheDocument();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, SPOTLIGHT_REVEAL_HOLD_MS + 60)); });
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("keeps keyboard focus inside the spotlight until dismissal", () => {
    const producer = { id: "producer", name: "Verified Producer", ap: 8500, deals: 3, photo_url: null };
    render(<><button>Open My Leads</button><ProductionSpotlightSequence result={{ day: "2026-11-30", producer }} onClose={vi.fn()} /></>);
    const dialog = screen.getByRole("dialog", { name: "Top Producer" });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(screen.queryByRole("button", { name: "Open My Leads" })).toBeNull();
  });
});
