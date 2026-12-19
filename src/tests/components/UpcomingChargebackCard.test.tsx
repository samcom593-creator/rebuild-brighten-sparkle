import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";

const result = vi.hoisted(() => ({ data: [] as unknown[], error: null as unknown }));
vi.mock("@/integrations/supabase/client", () => {
  const chain: Record<string, unknown> = {};
  for (const k of ["select", "eq", "order"]) chain[k] = () => chain;
  chain.limit = () => Promise.resolve(result);
  return { supabase: { from: () => chain } };
});
import { UpcomingChargebackCard } from "@/components/dashboard/AgentPeerAndChargebackCards";

const mount = () => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter><UpcomingChargebackCard agentId="agent-a" /></MemoryRouter></QueryClientProvider>);

describe("agent Home chargeback card", () => {
  it("reads as Policies to save with one action, not a rose loss tally", async () => {
    result.data = [
      { carrier: "Foresters", policy_number: "F1", amount: 420, chargeback_on: "2026-12-01", status: "outstanding", reason: null },
      { carrier: "Foresters", policy_number: "F2", amount: 300, chargeback_on: "2026-11-01", status: "paid_to:Synthetic", reason: null },
    ];
    result.error = null;
    mount();
    expect(await screen.findByText("2 policies to save")).toBeInTheDocument();
    expect(screen.getByText(/Start with Foresters #F1/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Work my clients" })).toHaveAttribute("href", "/dashboard/agent-pipeline");
    expect(screen.queryByText(/chargebacks ·/)).toBeNull();
    expect(screen.queryByText(/Charged back/)).toBeNull();
  });

  it("shows a clean book as All clear", async () => {
    result.data = [];
    result.error = null;
    mount();
    expect(await screen.findByText("All clear")).toBeInTheDocument();
  });

  it("never reads a failed load as a clean book", async () => {
    result.data = null as unknown as unknown[];
    result.error = new Error("feed down");
    mount();
    expect(await screen.findByText(/did not load/)).toBeInTheDocument();
    expect(screen.queryByText("All clear")).toBeNull();
  });

  it("keeps rose alarm styling out of the card source", () => {
    const src = readFileSync(resolve(__dirname, "../../components/dashboard/AgentPeerAndChargebackCards.tsx"), "utf8");
    const body = src.slice(src.indexOf("import "));
    for (const banned of ["ShieldAlert", "rose-", "Charged back", "\"$0\""]) expect(body).not.toContain(banned);
  });
});
