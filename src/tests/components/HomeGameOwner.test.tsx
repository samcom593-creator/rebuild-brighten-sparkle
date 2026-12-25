import { act, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { OwnerShortcutChips } from "@/components/dashboard/OwnerShortcutChips";
import { TargetMeter } from "@/components/dashboard/TargetMeter";
import { CountOnMount } from "@/components/dashboard/CountOnMount";

vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "owner" } }) }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc: () => Promise.resolve({ data: null, error: null }) } }));

let reducedNow = false;
vi.mock("framer-motion", async (orig) => ({ ...(await orig<typeof import("framer-motion")>()), useReducedMotion: () => reducedNow }));

function setReduced(reduce: boolean) {
  reducedNow = reduce;
  window.matchMedia = ((q: string) => ({
    matches: reduce && q.includes("reduce"), media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

beforeEach(() => setReduced(false));
afterEach(() => vi.useRealTimers());

describe("OwnerShortcutChips", () => {
  it("keeps all five shortcuts in order", () => {
    const qc = new QueryClient();
    render(<QueryClientProvider client={qc}><MemoryRouter><OwnerShortcutChips onReviewHires={() => {}} onOperations={() => {}} /></MemoryRouter></QueryClientProvider>);
    const nav = screen.getByRole("navigation", { name: "Production actions" });
    expect(nav.className).toContain("galaxy-home-chips");
    const items = Array.from(nav.querySelectorAll("a, button")).map((n) => n.textContent?.trim() ?? "");
    expect(items).toHaveLength(5);
    expect(items[0]).toBe("Top Producers");
    expect(items[1]).toBe("Review new hires");
    expect(items[2]).toBe("Master onboarding");
    expect(items[3]).toMatch(/^Lead training/);
    expect(items[4]).toBe("Meeting attendance and leads");
    expect(nav.querySelector('a[href="/dashboard/leaderboard"]')).not.toBeNull();
    expect(nav.querySelector('a[href="/dashboard/onboarding-master"]')).not.toBeNull();
    expect(nav.querySelector('a[href="/dashboard/lead-training"]')).not.toBeNull();
  });
});

describe("TargetMeter", () => {
  it("shows the true percent and animates on mount", () => {
    render(<TargetMeter percent={29.4} label="m" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "29");
    const fill = screen.getByTestId("target-meter-fill");
    expect(fill.className).toContain("galaxy-meter-fill--enter");
    expect(fill.style.transform).toBe("scaleX(0.294)");
    expect(screen.queryByTestId("target-meter-sheen")).toBeNull();
  });
  it("sweeps a sheen at 100 percent or more, clamped to the true 100", () => {
    render(<TargetMeter percent={140} label="m" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByTestId("target-meter-sheen")).toBeInTheDocument();
  });
  it("adds no animation class under reduced motion and keeps the true percent", () => {
    setReduced(true);
    render(<TargetMeter percent={100} label="m" />);
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "100");
    expect(screen.getByTestId("target-meter-fill").className).not.toContain("enter");
    expect(screen.queryByTestId("target-meter-sheen")).toBeNull();
  });
});

describe("CountOnMount", () => {
  it("prints the real value at once under reduced motion", () => {
    setReduced(true);
    render(<CountOnMount value={14000} format={(n) => `$${n}`} />);
    expect(screen.getByText("$14000")).toBeInTheDocument();
  });
  it("settles on the real value after the count-up", () => {
    vi.useFakeTimers();
    render(<CountOnMount value={14000} format={(n) => `$${n}`} delayMs={40} />);
    act(() => { vi.advanceTimersByTime(3000); });
    expect(screen.getByText("$14000")).toBeInTheDocument();
  });
});
