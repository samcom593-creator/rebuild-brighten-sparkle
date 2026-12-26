import { render, screen, fireEvent } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { AgentDayPlan } from "@/components/dashboard/AgentDayPlan";
import { MoneyComparison } from "@/components/finances/MoneyComparison";
import { dailyGap, incomePace, netMovement, nextPlay, weekChange } from "@/lib/productionCoach";
import { leadsWaitingSummary } from "@/lib/myLeads";

const feed = vi.hoisted(() => ({
  data: { has_agent: true, ap_today: 750.01, ap_target: 1000, deals_today: 1, goal: 3, personal_deal_goal: 2,
    reviews_today: 1, review_goal: 2, streak: 0, focus: "production" as const, review_points_week: 2, reviewed_call_ids: [],
    best_day_deals: 0, previous_best_day_deals: 0 },
  isError: false, isPending: false, refetch: vi.fn(),
}));
vi.mock("@/hooks/useAgentMomentum", () => ({ useAgentMomentum: () => feed }));
const burst = vi.hoisted(() => vi.fn(async (_kind: string, _origin?: unknown) => undefined));
vi.mock("@/lib/celebrate", async (orig) => ({ ...(await orig<typeof import("@/lib/celebrate")>()), celebrate: burst }));
const empty = leadsWaitingSummary([]);
const leads = { ...empty, open: 8, toCall: 5, callbacks: 2, neverCalled: 3 };
beforeEach(() => { feed.isError = false; burst.mockClear(); window.localStorage.clear(); });

describe("Daily production plan", () => {
  it("prioritizes promised calls and shows the actual gap to the higher standard", () => {
    render(<MemoryRouter><AgentDayPlan waiting={leads} pos={1} /></MemoryRouter>);
    expect(screen.getByRole("link", { name: "Work due callbacks" })).toHaveAttribute("href", "/dashboard/my-leads");
    expect(screen.getByText(/\$249.99 to target/)).toHaveTextContent("2 deals to go");
    expect(screen.getByRole("link", { name: "1 POS ready" })).toHaveAttribute("href", "/dashboard/my-leads?category=pos");
  });
  it("before the first deal states the target as a goal, never $0 or an empty bar", () => {
    const saved = { ...feed.data };
    Object.assign(feed.data, { ap_today: 0, deals_today: 0 });
    const view = render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
    expect(screen.getByText("Today's target")).toBeInTheDocument();
    expect(screen.getByText("Your first deal today starts the count.")).toBeInTheDocument();
    expect(view.container.textContent).not.toMatch(/\$0(?![\d,])/);
    expect(view.container.textContent).not.toMatch(/to target|to go/);
    Object.assign(feed.data, saved);
  });
  it("falls back to review or pipeline with no callable leads", () => {
    for (const w of [empty, { ...empty, held: 3 }, { ...empty, scheduled: 4 }, { ...empty, closedHours: 1 }]) {
      expect(nextPlay(w, 1).to).toBe("/dashboard/training/library?tab=audit");
      expect(nextPlay(w, 0).to).toBe("/dashboard/agent-pipeline");
    }
  });
  it("distinguishes follow-ups without times, untouched leads and retries", () => {
    const w = { ...leads, callbacks: 0 };
    expect(nextPlay({ ...w, followupsWithoutTime: 2 }, 1).label).toBe("Work follow-ups");
    expect(nextPlay(w, 0).title).toBe("Get the first result");
    expect(nextPlay({ ...w, neverCalled: 0 }, 0).title).toBe("Work the next lead");
  });
  it("keeps the action available through a goal error without reporting a false gap", () => {
    feed.isError = true;
    render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
    expect(screen.queryByText(/to target/)).toBeNull();
    fireEvent.click(screen.getByText("Retry goals"));
    expect(feed.refetch).toHaveBeenCalledOnce();
    expect(screen.getByText("Work due callbacks")).toBeInTheDocument();
  });
  it("caps progress and preserves higher personal targets", () => {
    expect(dailyGap({ ...feed.data, personal_deal_goal: 5, ap_today: 1400 })).toMatchObject({ premium: 0, pct: 100, dealsLeft: 4 });
    expect(dailyGap({ ...feed.data, ap_target: 0 })).toBeNull();
    expect(dailyGap(undefined)).toBeNull();
  });
});

describe("Comparable production", () => {
  it("compares a full projection to a full goal", () => {
    expect(incomePace(7000, 10000)).toEqual({ gap: 3000, pct: 70 });
    expect(incomePace(11000, 10000)).toEqual({ gap: -1000, pct: 100 });
    expect(incomePace(null, 10000)).toBeNull();
  });
  it("excludes today from the two seven-day periods", () => {
    expect(weekChange([...Array(7).fill(10), ...Array(7).fill(5), 9000])).toEqual({ delta: -35, percent: -50 });
    expect(weekChange(Array(15).fill(0))).toEqual({ delta: 0, percent: null });
    expect(weekChange([1, 2])).toBeNull();
  });
  it("separates gross growth from chargeback impact", () => {
    expect(netMovement({ gross: 2000, chargebacks: 550 }, { gross: 1800, chargebacks: 100 }))
      .toEqual({ earnings: 200, retention: -450, net: -250 });
  });
  it("renders only real growth: a tie or a drop shows nothing (positive-only, Sam 2026-12-18)", () => {
    const view = render(<MoneyComparison current={100} previous={100} label="May" />);
    expect(view.container.textContent).toBe("");
    view.rerender(<MoneyComparison current={-150} previous={-50} label="May" />);
    expect(view.container.textContent).toBe("");
    expect(view.container.textContent).not.toMatch(/below/);
    view.rerender(<MoneyComparison current={100.01} previous={100} label="May" />);
    expect(screen.getByText("+$0.01 vs May")).toBeInTheDocument();
  });
});

describe("earned beats on the day plan (only from the goals already loaded)", () => {
  const withData = (patch: Partial<typeof feed.data>, run: () => void) => {
    const saved = { ...feed.data };
    Object.assign(feed.data, patch);
    try { run(); } finally { Object.assign(feed.data, saved); }
  };

  it("marks the first deal of the day once, then stays calm on the next visit", () => {
    withData({ deals_today: 1, ap_today: 400 }, () => {
      const first = render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
      expect(burst).toHaveBeenCalledTimes(1);
      expect(burst.mock.calls[0][0]).toBe("save");
      expect(screen.getByText("First deal of the day is on the board.")).toHaveClass("apex-pop");
      first.unmount();
      render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
      expect(burst).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("First deal of the day is on the board.")).toBeNull();
    });
  });

  it("hitting the premium target fires one win, not a second burst for the first deal", () => {
    withData({ deals_today: 2, ap_today: 1000 }, () => {
      render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
      expect(burst).toHaveBeenCalledTimes(1);
      expect(burst.mock.calls[0][0]).toBe("win");
      expect(screen.getByText("Today's premium target is hit.")).toBeInTheDocument();
    });
  });

  it("fires nothing before the first deal or when the goals did not load", () => {
    withData({ deals_today: 0, ap_today: 0 }, () => {
      render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
    });
    feed.isError = true;
    render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
    expect(burst).not.toHaveBeenCalled();
  });

  it("shows the real premium at first paint instead of counting up from zero", () => {
    withData({ deals_today: 1, ap_today: 750.01 }, () => {
      render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
      expect(screen.getByText("$750.01")).toBeInTheDocument();
    });
  });
});

describe("the day plan header", () => {
  it("drops the ready and due counter when both are zero, and keeps it otherwise", () => {
    const view = render(<MemoryRouter><AgentDayPlan waiting={empty} pos={0} /></MemoryRouter>);
    expect(view.container.textContent).not.toMatch(/0 ready/);
    view.unmount();
    render(<MemoryRouter><AgentDayPlan waiting={leads} pos={0} /></MemoryRouter>);
    expect(screen.getByText(/5 ready · 2 due/)).toBeInTheDocument();
  });
});

