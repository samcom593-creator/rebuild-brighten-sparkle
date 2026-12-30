import { render, screen, within, act, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnimatedPlayerCard } from "@/components/profile/AnimatedPlayerCard";

const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: api.rpc } }));

let reducedNow = false;
vi.mock("framer-motion", async (orig) => ({ ...(await orig<typeof import("framer-motion")>()), useReducedMotion: () => reducedNow }));

function setReduced(reduce: boolean) {
  reducedNow = reduce;
  window.matchMedia = ((q: string) => ({
    matches: reduce && q.includes("reduce"), media: q, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const card = {
  agentId: "a1", overall: 97, position: "MGR", apRank: 1, peerCount: 19,
  stats: [
    { key: "PRD", label: "Production", rating: 99, value: 119761.32, unit: "usd90" },
    { key: "DLS", label: "Deals", rating: 99, value: 78, unit: "count90" },
    { key: "PER", label: "Persistency", rating: null, value: null, unit: "pct" },
    { key: "ACT", label: "Activity", rating: 96, value: 14, unit: "days30" },
    { key: "REC", label: "Recruits", rating: 52, value: 1, unit: "count" },
    { key: "CTR", label: "Contracting", rating: 99, value: "submitted", unit: "state" },
  ],
};

function ratingOf(figure: HTMLElement, word: string) {
  return within(figure).getByText(word).previousElementSibling;
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AnimatedPlayerCard agentId="a1" name="Edwin Example" />
    </QueryClientProvider>,
  );
}

// react-query batches its notifications through setTimeout and retries a failed
// read after a backoff, both held back by the fake timers, so the flush advances
// the clock in short steps until the card leaves its loading state.
async function flush() {
  for (const step of [0, 0, 1100, 1100]) {
    await act(async () => { await vi.advanceTimersByTimeAsync(step); });
    if (!document.querySelector(".galaxy-player-card--loading")) return;
  }
}

async function settle(ms: number) {
  await act(async () => { await vi.advanceTimersByTimeAsync(ms); });
}

beforeEach(() => {
  // Fake timers only for the animation clock. queueMicrotask stays real so the
  // mocked rpc promise resolves and the card leaves its loading state.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "requestAnimationFrame", "cancelAnimationFrame"] });
  setReduced(false);
  api.rpc.mockReset().mockResolvedValue({ data: card, error: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("AnimatedPlayerCard", () => {
  it("prints the same numbers under reduced motion, at once", async () => {
    setReduced(true);
    mount();
    await flush();
    const figure = screen.getByRole("figure", { name: "Edwin Example: overall 97, Manager, Icon card" });
    expect(figure.querySelector(".galaxy-player-card__overall")).toHaveTextContent("97");
    expect(ratingOf(figure, "Production")).toHaveTextContent("99");
    expect(ratingOf(figure, "Deals")).toHaveTextContent("99");
    expect(ratingOf(figure, "Persistency")).toHaveTextContent("--");
    expect(ratingOf(figure, "Activity")).toHaveTextContent("96");
    expect(ratingOf(figure, "Recruits")).toHaveTextContent("52");
    expect(ratingOf(figure, "Contracting")).toHaveTextContent("99");
    expect(ratingOf(figure, "Recruits")).toHaveAttribute("data-tone", "weak");
    expect(ratingOf(figure, "Persistency")).toHaveAttribute("data-tone", "none");
    expect(api.rpc).toHaveBeenCalledTimes(1);
  });

  it("counts up on mount and settles on the same numbers", async () => {
    mount();
    await flush();
    const figure = screen.getByRole("figure", { name: "Edwin Example: overall 97, Manager, Icon card" });
    await settle(60);
    expect(figure.querySelector(".galaxy-player-card__overall")?.textContent).not.toBe("0");
    // Contracting starts 240ms after mount, so it is still in its wait phase.
    expect(ratingOf(figure, "Contracting")).toHaveTextContent("0");
    await settle(3000);
    expect(figure.querySelector(".galaxy-player-card__overall")).toHaveTextContent("97");
    expect(ratingOf(figure, "Production")).toHaveTextContent("99");
    expect(ratingOf(figure, "Deals")).toHaveTextContent("99");
    expect(ratingOf(figure, "Persistency")).toHaveTextContent("--");
    expect(ratingOf(figure, "Activity")).toHaveTextContent("96");
    expect(ratingOf(figure, "Recruits")).toHaveTextContent("52");
    expect(ratingOf(figure, "Contracting")).toHaveTextContent("99");
  });

  it("leaves the card out when the viewer may not see this agent", async () => {
    api.rpc.mockResolvedValue({ data: null, error: { message: "not allowed", code: "42501" } });
    mount();
    await flush();
    expect(screen.queryByRole("figure")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows any other failure as an error line", async () => {
    api.rpc.mockResolvedValue({ data: null, error: { message: "timeout" } });
    mount();
    await flush();
    expect(screen.getByRole("alert")).toHaveTextContent("The player card could not load: timeout");
  });
});
