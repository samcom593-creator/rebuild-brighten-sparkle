import { render, screen, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AgentPlayerCard, AgentPlayerStats } from "@/components/dashboard/AgentPlayerCard";
import { parsePlayerCard, statValueLine, tierFor } from "@/lib/playerCard";

const api = vi.hoisted(() => ({ rpc: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc: api.rpc } }));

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

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AgentPlayerCard agentId="a1" name="Edwin Example" />
      <AgentPlayerStats agentId="a1" />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.rpc.mockReset().mockResolvedValue({ data: card, error: null });
});

describe("agent player card", () => {
  it("shows the overall, position, initials and the six rated stats from one read", async () => {
    mount();
    const figure = await screen.findByRole("figure", { name: "Edwin Example: overall 97, Manager, Icon card" });
    expect(within(figure).getByText("97")).toBeVisible();
    expect(within(figure).getByText("Manager")).toBeVisible();
    expect(within(figure).getByText("EE")).toBeVisible();
    expect(within(figure).getByText("Production").previousElementSibling).toHaveTextContent("99");
    expect(within(figure).getByText("Persistency").previousElementSibling).toHaveTextContent("--");
    expect(within(figure).getByText("Recruits").previousElementSibling).toHaveAttribute("data-tone", "weak");
    expect(api.rpc).toHaveBeenCalledTimes(1);
    expect(api.rpc).toHaveBeenCalledWith("agent_player_card", { p_agent: "a1" });
  });

  it("explains every rating with the real number behind it", async () => {
    mount();
    const stats = await screen.findByRole("region", { name: "Player stats" });
    expect(within(stats).getByText("#1 of 19 in production, last 90 days")).toBeVisible();
    expect(within(stats).getByText("$119,761 posted in 90 days")).toBeVisible();
    expect(within(stats).getByText("78 deals in 90 days")).toBeVisible();
    expect(within(stats).getByText("Not enough history yet")).toBeVisible();
    expect(within(stats).getByText("14 selling days in the last 30")).toBeVisible();
    expect(within(stats).getByText("1 active recruit")).toBeVisible();
    expect(within(stats).getByText("Submitted to Ethos")).toBeVisible();
  });

  it("leaves the card out when the viewer may not see this agent", async () => {
    api.rpc.mockResolvedValue({ data: null, error: { message: "not allowed", code: "42501" } });
    mount();
    await vi.waitFor(() => expect(api.rpc).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 0));
    expect(screen.queryByRole("figure")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows any other failure as an error line", async () => {
    api.rpc.mockResolvedValue({ data: null, error: { message: "timeout" } });
    mount();
    expect(await screen.findByRole("alert", {}, { timeout: 4000 })).toHaveTextContent("The player card could not load: timeout");
  });
});

describe("player card parsing", () => {
  it("rates tiers and refuses an unknown stat", () => {
    expect(tierFor(90)).toBe("icon");
    expect(tierFor(80)).toBe("elite");
    expect(tierFor(70)).toBe("rare");
    expect(tierFor(69)).toBe("base");
    expect(() => parsePlayerCard({ ...card, stats: [{ key: "XXX", unit: "pct" }] })).toThrow();
  });
  it("words the owner and a seller who has not sold", () => {
    expect(statValueLine({ key: "CTR", label: "Contracting", rating: 99, value: "owner", unit: "state" })).toBe("Top of the hierarchy");
    expect(statValueLine({ key: "CTR", label: "Contracting", rating: null, value: null, unit: "state" })).toBe("Has not sold yet");
  });
});
