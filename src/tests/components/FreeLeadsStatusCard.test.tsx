import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { FreeLeadsStatus } from "@/components/dashboard/FreeLeadsStatusCard";

const rpc = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client", () => ({ supabase: { rpc } }));
import { FreeLeadsStatusCard } from "@/components/dashboard/FreeLeadsStatusCard";

const base: FreeLeadsStatus = {
  qualifies: false, reason: "server reason text", l30_alp: 0, tenure_days: 60, days_left_in_ramp: 0,
  needed_for_qual: 20000, qualifying_threshold: 20000, ramp_days: 30,
};
const show = async (status: Partial<FreeLeadsStatus>) => {
  rpc.mockResolvedValue({ data: { ...base, ...status }, error: null });
  render(<QueryClientProvider client={new QueryClient()}><FreeLeadsStatusCard agentId="agent-a" /></QueryClientProvider>);
  return screen.findByRole("heading", { name: "Free Leads" });
};

describe("Free Leads card", () => {
  it("never opens on a lock, Locked or a $0 headline", async () => {
    await show({ reason: "Live 60 days with no policy yet — not eligible" });
    expect(screen.queryByText("Locked")).toBeNull();
    expect(screen.queryByText(/\$0\b/)).toBeNull();
    expect(screen.queryByText(/not eligible/)).toBeNull();
    expect(screen.queryByText("0%")).toBeNull();
    expect(screen.getByText(/Your first posted policy starts your progress/)).toBeInTheDocument();
  });

  it("shows progress as a positive N% there with the amount that unlocks free leads", async () => {
    await show({ l30_alp: 5000, needed_for_qual: 15000 });
    expect(screen.getByText("25% there")).toBeInTheDocument();
    expect(screen.getByText("$5,000")).toBeInTheDocument();
    expect(screen.getByText("Write $15,000 more ALP in 30 days to unlock free leads.")).toBeInTheDocument();
    expect(screen.queryByText(/lead drops/)).toBeNull();
  });

  it("tells a trainee when free leads start instead of a shortfall", async () => {
    await show({ needed_for_qual: null as unknown as number, reason: "In training — free leads start once they are live" });
    expect(screen.getByText("Free leads start once you are live.")).toBeInTheDocument();
  });

  it("marks a qualifying producer active", async () => {
    await show({ qualifies: true, l30_alp: 24000, needed_for_qual: 0 });
    expect(screen.getByText("Active")).toBeInTheDocument();
    expect(screen.getByText(/keeps free leads on/)).toBeInTheDocument();
  });

  it("keeps lock and lead-drop vocabulary out of the source", () => {
    const src = readFileSync(resolve(__dirname, "../../components/dashboard/FreeLeadsStatusCard.tsx"), "utf8");
    for (const banned of ["Lock", "Locked", "lead drops", "{status.reason}", "Trailing 30d"]) {
      expect(src).not.toContain(banned);
    }
  });
});
