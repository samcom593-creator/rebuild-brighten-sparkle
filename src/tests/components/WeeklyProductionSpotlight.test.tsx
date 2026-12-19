import { act, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { ProductionSpotlightSequence } from "@/components/celebrations/ProductionSpotlightSequence";
import { DailyProductionSpotlight } from "@/components/celebrations/DailyProductionSpotlight";
import { weekClosedBefore, weeklySpotlightFromEdition } from "@/components/celebrations/weeklyProductionSpotlight";

// Same shape as the real weekly/2026-12-13.json the weekly plaques were printed from.
const LEADER = "95759777-1432-4210-8e9b-f174d79685a2";
const SECOND = "a60e70c5-f2d4-4a3d-bcdb-0002327f8e3f";
const THIRD = "b541becd-0c94-49f6-8186-316a2caa9d07";
const edition = (over: Record<string, unknown> = {}) => ({
  day: "2026-12-13", startDay: "2026-12-07", period: "weekly", stage: "final", reportHash: "x",
  cards: [
    { title: "Team production", summary: "$59,194.51 recognition total", path: "artwork/weekly/2026-12-13/a.png" },
    { producerId: LEADER, name: "Week Leader", ap: 36440.91, deals: 22, kind: "producer", honor: "Top Producer of the Week", leader: true },
    { producerId: SECOND, name: "Second Place", ap: 7268.64, deals: 4, kind: "producer", honor: "Weekly Achievement", leader: false },
    { producerId: THIRD, name: "Third Place", ap: 5484.96, deals: 3, kind: "producer", honor: "Weekly Achievement", leader: false },
  ],
  ...over,
});

const context = vi.hoisted(() => ({ day: "2026-12-14", weekly: null as unknown, downloads: [] as string[], rpcCalls: 0 }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "weekly-viewer-" + context.day }, session: null }) }));
vi.mock("@/hooks/useBusinessToday", () => ({ useBusinessToday: () => context.day }));
vi.mock("@/lib/looseSupabase", () => ({
  looseSupabase: { rpc: () => {
    context.rpcCalls++;
    return Promise.resolve({ error: null, data: {
      show_on: context.day, day: "2026-12-13", producer: { id: "daily", name: "Sunday Producer", ap: 4200, deals: 2, photo_url: null },
    } });
  } },
}));
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    storage: { from: () => ({ download: async (path: string) => {
      context.downloads.push(path);
      if (path.startsWith("weekly/") && context.weekly) {
        // jsdom's Blob has no text(); browsers do, and the weekly winner welcome already relies on it.
        const body = JSON.stringify(context.weekly);
        return { data: { text: async () => body }, error: null };
      }
      return { data: null, error: new Error("not found") };
    } }) },
  },
}));

function openSpotlight() {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={cache}><DailyProductionSpotlight /></QueryClientProvider>);
}

describe("Monday weekly spotlight", () => {
  it("only Mondays read last week, and the week is the one that closed the day before", () => {
    expect(weekClosedBefore("2026-12-14")).toBe("2026-12-13");
    expect(weekClosedBefore("2026-12-21")).toBe("2026-12-20");
    expect(weekClosedBefore("2027-01-04")).toBe("2027-01-03");
    for (const day of ["2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19", "2026-12-20"]) {
      expect(weekClosedBefore(day)).toBeNull();
    }
    expect(weekClosedBefore("not-a-day")).toBeNull();
  });

  it("uses the plaque numbers as printed: the crowned leader, the plaque's team total, every producer", () => {
    const spotlight = weeklySpotlightFromEdition(edition(), "2026-12-13");
    expect(spotlight).toMatchObject({ period: "weekly", start_day: "2026-12-07", day: "2026-12-13", team_total: 59194.51, team_deals: 29 });
    expect(spotlight?.producer).toMatchObject({ id: LEADER, name: "Week Leader", ap: 36440.91, deals: 22 });
    expect(spotlight?.producer.photo_url).toBeUndefined();
    expect(spotlight?.leaders?.map(row => row.id)).toEqual([LEADER, SECOND, THIRD]);
  });

  it("refuses anything that is not that exact, finished week", () => {
    expect(weeklySpotlightFromEdition(edition(), "2026-12-06")).toBeNull();
    expect(weeklySpotlightFromEdition(edition({ stage: "live" }), "2026-12-13")).toBeNull();
    expect(weeklySpotlightFromEdition(edition({ period: "monthly" }), "2026-12-13")).toBeNull();
    expect(weeklySpotlightFromEdition(edition({ startDay: undefined }), "2026-12-13")).toBeNull();
    const noLeader = edition();
    (noLeader.cards as Array<Record<string, unknown>>).forEach(card => { card.leader = false; });
    expect(weeklySpotlightFromEdition(noLeader, "2026-12-13")).toBeNull();
    expect(weeklySpotlightFromEdition(null, "2026-12-13")).toBeNull();
  });

  it("leaves the team total off rather than adding rows up when the team plaque is missing", () => {
    const base = edition();
    const spotlight = weeklySpotlightFromEdition({ ...base, cards: (base.cards as unknown[]).slice(1) }, "2026-12-13");
    expect(spotlight?.team_total).toBeNull();
    expect(spotlight?.team_deals).toBeNull();
  });

  it("shows last week's board, then the crowned Top Producer of the Week", () => {
    vi.useFakeTimers();
    try {
      const spotlight = weeklySpotlightFromEdition(edition(), "2026-12-13")!;
      render(<ProductionSpotlightSequence result={spotlight} onClose={vi.fn()} />);
      expect(screen.getByRole("dialog", { name: "Last week's leaderboard" })).toBeVisible();
      expect(screen.getByText(/^Week of Dec 7\s*–\s*13 · Posted annual premium$/)).toBeVisible();
      expect(screen.getByLabelText("Team production $59,195, 29 deals from 3 producers")).toBeVisible();
      expect(screen.getAllByText("Top Producer of the Week")[0]).toBeVisible();
      act(() => vi.advanceTimersByTime(10_000));
      expect(screen.getByRole("dialog", { name: "Top Producer of the Week" })).toBeVisible();
      expect(screen.getByText("$36,441")).toBeVisible();
      expect(screen.getByText(/^22 posted deals · Week of Dec 7\s*–\s*13 · Annual premium$/)).toBeVisible();
      expect(screen.getByText("👑")).toBeInTheDocument();
    } finally { vi.useRealTimers(); }
  });

  it("names a week that crosses months in full", () => {
    const spotlight = weeklySpotlightFromEdition(edition({ day: "2026-12-06", startDay: "2026-11-30" }), "2026-12-06")!;
    render(<ProductionSpotlightSequence result={spotlight} onClose={vi.fn()} />);
    expect(screen.getByText(/^Week of Nov 30\s*–\s*Dec 6 · Posted annual premium$/)).toBeVisible();
  });

  it("on Monday the sign-in spotlight reads last week's plaques instead of the daily board", async () => {
    context.day = "2026-12-14"; context.weekly = edition(); context.downloads = []; context.rpcCalls = 0;
    openSpotlight();
    expect(await screen.findByRole("dialog", { name: "Last week's leaderboard" })).toBeInTheDocument();
    expect(context.downloads).toContain("weekly/2026-12-13.json");
    expect(context.rpcCalls).toBe(0);
  });

  it("on Monday before the week's plaques are final, the daily board still shows", async () => {
    context.day = "2026-12-21"; context.weekly = null; context.downloads = []; context.rpcCalls = 0;
    openSpotlight();
    expect(await screen.findByRole("dialog", { name: "Top Producer" })).toBeInTheDocument();
    expect(context.downloads).toContain("weekly/2026-12-20.json");
    expect(context.rpcCalls).toBe(1);
  });

  it("Tuesday to Sunday never look for a weekly edition", async () => {
    context.day = "2026-12-15"; context.weekly = edition(); context.downloads = []; context.rpcCalls = 0;
    openSpotlight();
    expect(await screen.findByRole("dialog", { name: "Top Producer" })).toBeInTheDocument();
    expect(context.downloads.filter(path => path.startsWith("weekly/"))).toEqual([]);
    expect(context.rpcCalls).toBe(1);
  });
});
