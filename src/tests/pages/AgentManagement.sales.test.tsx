import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

// 1,500 old deals, then one sold an hour ago: the server hands back 1,000 rows at most.
const db = vi.hoisted(() => ({ deals: [] as unknown[], failDeals: false }));
vi.mock("@/integrations/supabase/client", () => {
  const read = (table: string) => {
    let range: [number, number] | null = null;
    let windowed = false;
    const answer = () => {
      if (table === "agents") return { data: [{ id: "a1", user_id: "u1", display_name: "Recent Seller", onboarding_stage: "live", license_status: "licensed", stage_changed_at: null, is_deactivated: false, profile: null }], error: null };
      if (table !== "deals") return { data: [], error: null };
      if (db.failDeals) return { data: null, error: new Error("deals read failed") };
      if (windowed) return { data: [], error: null };
      const [from, to] = range ?? [0, 999];
      return { data: db.deals.slice(from, Math.min(to + 1, from + 1000)), error: null };
    };
    const chain: Record<string, unknown> = {};
    for (const m of ["select", "in", "order", "eq", "is"]) chain[m] = () => chain;
    chain.or = () => { windowed = true; return chain; };
    chain.range = (from: number, to: number) => { range = [from, to]; return chain; };
    chain.then = (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve(answer()).then(ok, bad);
    return chain;
  };
  return { supabase: { from: read } };
});
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ isAdmin: true, isManager: false }) }));
vi.mock("@/hooks/useMyDownline", () => ({ useMyDownline: () => ({ data: [] }) }));
vi.mock("@/hooks/usePortalLoginSender", () => ({ usePortalLoginSender: () => ({ sending: false, send: vi.fn() }) }));
import { ConfirmProvider } from "@/hooks/useConfirm";
import AgentManagement from "@/pages/AgentManagement";

const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ConfirmProvider><MemoryRouter><AgentManagement /></MemoryRouter></ConfirmProvider>
  </QueryClientProvider>,
);

describe("Agent Management sales reads", () => {
  beforeEach(() => {
    const deal = (iso: string) => ({ agent_id: "a1", annual_premium: 1, posted_at: iso, created_at: iso });
    db.deals = [...Array.from({ length: 1500 }, () => deal("2025-01-01T00:00:00Z")), deal(new Date(Date.now() - 3_600_000).toISOString())];
    db.failDeals = false;
  });
  it("counts every deal, so someone who sold today is not marked Risk", async () => {
    open();
    expect(await screen.findByText("Recent Seller")).toBeInTheDocument();
    expect(screen.getByText("$1,501")).toBeInTheDocument();
// Once on the tile, once on the agent's own card.
    expect(screen.getAllByText("Healthy")).toHaveLength(2);
    expect(screen.getAllByText("Risk")).toHaveLength(1);
  });
  it("says the page failed instead of showing $0 when the sales read fails", async () => {
    db.failDeals = true;
    open();
    await waitFor(() => expect(screen.getByRole("alert")).toBeInTheDocument());
    expect(screen.queryByText("Recent Seller")).toBeNull();
  });
});
