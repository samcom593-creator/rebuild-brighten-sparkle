import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ProductionSpotlightSequence } from "@/components/celebrations/ProductionSpotlightSequence";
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

  it("shows all nine producers and keeps both pages open until the viewer acts", () => {
    vi.useFakeTimers();
    try {
      const leaders = Array.from({ length: 9 }, (_, i) => ({ id: String(i), name: "Producer " + (i + 1), ap: 9000 - i * 1000, deals: 9 - i }));
      const close = vi.fn();
      render(<ProductionSpotlightSequence result={{ day: "2026-11-30", producer: { ...leaders[0], photo_url: null }, leaders }} onClose={close} />);
      expect(screen.getByRole("dialog", { name: "Production leaderboard" })).toBeVisible();
      expect(screen.getByText("Producer 5")).toBeVisible();

      expect(screen.getByText("Producer 9")).toBeVisible();
      expect(screen.getByText("Producer 1")).toBeVisible();
      act(() => vi.advanceTimersByTime(60000));
      expect(screen.getByRole("dialog", { name: "Production leaderboard" })).toBeVisible();
      fireEvent.click(screen.getByRole("button", { name: "Show top producer" }));
      expect(screen.getByRole("dialog", { name: "Top Producer" })).toBeVisible();
      expect(screen.queryByText("Producer 9")).toBeNull();
      expect(screen.getByText("Producer 1")).toBeVisible();
      act(() => vi.advanceTimersByTime(1499));
      expect(close).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(60000));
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

  it("shows again on a new Phoenix day and supports early dismissal", async () => {
    context.day = "2026-12-03";
    openSpotlight();
    expect(await screen.findByRole("dialog", { name: "Top Producer" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("leaves focus and pointer access with the page while the intro plays", () => {
    const followLink = vi.fn();
    const producer = { id: "producer", name: "Verified Producer", ap: 8500, deals: 3, photo_url: null };
    const { rerender } = render(<button onClick={followLink}>Open My Leads</button>);
    const pageButton = screen.getByRole("button", { name: "Open My Leads" });
    pageButton.focus();
    rerender(<>
      <button onClick={followLink}>Open My Leads</button>
      <ProductionSpotlightSequence result={{ day: "2026-11-30", producer }} onClose={vi.fn()} />
    </>);
    expect(screen.getByRole("dialog", { name: "Top Producer" })).toBeVisible();
    expect(document.activeElement).toBe(pageButton);
    expect(document.body.style.pointerEvents).not.toBe("none");
    fireEvent.click(pageButton);
    expect(followLink).toHaveBeenCalledOnce();
  });
});
