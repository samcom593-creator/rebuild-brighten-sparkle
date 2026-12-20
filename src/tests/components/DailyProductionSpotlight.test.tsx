import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ProductionSpotlightSequence, SPOTLIGHT_REVEAL_HOLD_MS } from "@/components/celebrations/ProductionSpotlightSequence";
import { DailyProductionSpotlight } from "@/components/celebrations/DailyProductionSpotlight";

const context = vi.hoisted(() => ({ day: "2026-12-02", userId: "spotlight-agent", calls: 0, available: true, lastSignIn: undefined as string | undefined, sessionId: undefined as string | undefined }));
const tokenFor = (sessionId: string) => ["h", btoa(JSON.stringify({ session_id: sessionId })).replace(/=+$/, ""), "s"].join(".");
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({
  user: { id: context.userId, last_sign_in_at: context.lastSignIn },
  session: context.sessionId ? { access_token: tokenFor(context.sessionId) } : null,
}) }));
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

  it("shows only the ranked winners when the server sends no agency total (every login but the owner's)", () => {
    const leaders = [{ id: "a", name: "Riley Moss", ap: 4200, deals: 2 }, { id: "b", name: "Avery Lane", ap: 1800, deals: 1 }];
    render(<ProductionSpotlightSequence result={{ day: "2026-11-30", producer: { ...leaders[0], photo_url: null }, leaders, team_total: null, team_deals: null }} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "Production leaderboard" })).toBeVisible();
    expect(screen.getByText("Riley Moss")).toBeVisible();
    expect(screen.queryByText("Team production")).toBeNull();
    expect(screen.queryByLabelText(/^Team production/)).toBeNull();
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

  it("gives a clear Continue button once the top producer has been shown", () => {
    vi.useFakeTimers();
    try {
      const leaders = Array.from({ length: 3 }, (_, i) => ({ id: String(i), name: "Producer " + (i + 1), ap: 3000 - i * 1000, deals: 3 - i }));
      const close = vi.fn();
      render(<ProductionSpotlightSequence result={{ day: "2026-11-30", producer: { ...leaders[0], photo_url: null }, leaders }} onClose={close} />);
      // On the board there is no way out yet: the top producer has not been shown.
      expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Show top producer" }));
      expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
      act(() => vi.advanceTimersByTime(SPOTLIGHT_REVEAL_HOLD_MS));
      expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
      // Going back to the board keeps the way out on screen: the two screens no longer only lead to each other.
      fireEvent.click(screen.getByRole("button", { name: "View leaderboard" }));
      fireEvent.click(screen.getByRole("button", { name: "Continue" }));
      expect(close).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
  });

  it("plays once a day: no replay when anything signs in again, here or elsewhere (Sam 2026-12-09)", async () => {
    context.day = "2026-12-05"; context.sessionId = "browser-session-1"; context.lastSignIn = "2026-12-05T15:00:00Z";
    const first = openSpotlight();
    expect(await screen.findByRole("dialog", { name: "Top Producer" })).toBeInTheDocument();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, SPOTLIGHT_REVEAL_HOLD_MS + 60)); });
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    first.unmount();
    // A check script signs in on the same account: the account's last sign-in moves, this browser's session does not.
    context.lastSignIn = "2026-12-05T22:10:44Z";
    const calls = context.calls;
    const again = openSpotlight();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(context.calls).toBe(calls);
    again.unmount();
    // The person signs in again on this browser: still seen today, no replay ("it keeps popping up the leader board").
    context.sessionId = "browser-session-2";
    const fresh = openSpotlight();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fresh.unmount();
    // Next day it plays again.
    context.day = "2026-12-06";
    const tomorrow = openSpotlight();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    tomorrow.unmount();
    context.sessionId = undefined; context.lastSignIn = undefined;
  });

  it("a reload before it was closed does not start it over", async () => {
    context.day = "2026-12-07"; context.sessionId = "reload-session";
    const first = openSpotlight();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    first.unmount();
    const calls = context.calls;
    const again = openSpotlight();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(context.calls).toBe(calls);
    again.unmount();
    context.sessionId = undefined;
  });

  it("counts a record written the old way for its day", async () => {
    context.day = "2026-12-06"; context.sessionId = "browser-session-3";
    localStorage.setItem("galaxy.production-leaderboard-intro:" + context.userId, "2026-12-06:2026-12-06T14:02:11.123Z");
    const view = openSpotlight();
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    view.unmount();
    context.sessionId = undefined;
  });

  it("keeps keyboard focus inside the spotlight until dismissal", () => {
    const producer = { id: "producer", name: "Verified Producer", ap: 8500, deals: 3, photo_url: null };
    render(<><button>Open My Leads</button><ProductionSpotlightSequence result={{ day: "2026-11-30", producer }} onClose={vi.fn()} /></>);
    const dialog = screen.getByRole("dialog", { name: "Top Producer" });
    expect(dialog).toContainElement(document.activeElement as HTMLElement);
    expect(screen.queryByRole("button", { name: "Open My Leads" })).toBeNull();
  });
});
