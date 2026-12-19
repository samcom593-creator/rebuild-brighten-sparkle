import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { producerWorkspaceFixture } from "@/tests/helpers/producerWorkspaceFixture";
import type { ProducerWorkspace } from "@/lib/producerWorkspace";

const facts = vi.hoisted(() => ({ data: undefined as ProducerWorkspace | undefined, isLoading: false, isError: false, refetch: vi.fn() }));
vi.mock("@/hooks/useProducerWorkspace", () => ({ useProducerWorkspace: () => facts }));
import { ProducerWorkspaceCard } from "@/components/dashboard/ProducerWorkspaceCard";

const mount = () => render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><ProducerWorkspaceCard agentId="producer-a" /></MemoryRouter></QueryClientProvider>);
beforeEach(() => { facts.data = producerWorkspaceFixture(); facts.isLoading = false; facts.isError = false; });

describe("producer workspace card", () => {
  it("distinguishes posted ALP from partial carrier evidence and missing payment evidence", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Your $20,000 month" })).toBeInTheDocument();
    expect(screen.getByText("of $20,000 posted ALP")).toBeInTheDocument();
    // No carrier evidence in the fixture: the tiles stay hidden instead of printing a dash or $0.
    expect(screen.queryByText(/Payment confirm/)).toBeNull();
    expect(screen.queryByText("Carrier in force · written this month")).toBeNull();
    expect(screen.queryByText("Active after 90 days")).toBeNull();
    expect(screen.getByText("Personal policies posted")).toBeInTheDocument();
    // Directive 1/4: no dial counters, call-outcome rates or retired dialer names on the agent's card.
    expect(screen.queryByText(/sale-disposition/)).toBeNull();
    expect(screen.queryByText(/Required calls/)).toBeNull();
    expect(screen.queryByText(/ReadyMode/)).toBeNull();
    expect(screen.queryByText(/completed provider calls/)).toBeNull();
    expect(screen.queryByText(/No carrier evidence/)).toBeNull();
    expect(screen.getByText("Based on your last 6 posted policies.")).toBeInTheDocument();
    expect(screen.queryByText("20 completed calls per selling day")).not.toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Work my clients" })).toHaveAttribute("href", "/dashboard/agent-pipeline");
  });

  it("does not fabricate zero production or a streak when the verified read fails", () => {
    facts.data = undefined; facts.isError = true;
    mount();
    expect(screen.getByText(/Your plan could not be verified/)).toBeInTheDocument();
    expect(screen.queryByText(/selling-day production streak/)).toBeNull();
    expect(screen.queryByText("$0")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("does not ask a producer who already hit the goal to build a calling baseline", () => {
    facts.data!.production_ap = 21000;
    facts.data!.activity.sample_policies = 0;
    facts.data!.activity.sample_calls = 0;
    facts.data!.activity.sample_sold_calls = 0;
    mount();
    expect(screen.getByText("Goal hit")).toBeInTheDocument();
    expect(screen.getByText(/Your monthly production goal is complete/)).toBeInTheDocument();
    expect(screen.queryByText(/Your calling estimate needs/)).toBeNull();
  });

  it("keeps dial counters and retired dialer wording out of the card source", () => {
    const src = readFileSync(resolve(__dirname, "../../components/dashboard/ProducerWorkspaceCard.tsx"), "utf8");
    for (const banned of ["ReadyMode", "sample_calls", "sample_sold_calls", "completed_today", "saleDispositionRate", "No carrier evidence", "Behind pace"]) {
      expect(src).not.toContain(banned);
    }
  });

  it("frames an agent under the pace line positively: no behind chip, no pace target, no $0", () => {
    mount();
    expect(screen.getByText("Keep going")).toBeInTheDocument();
    expect(screen.queryByText(/Behind pace/)).toBeNull();
    expect(screen.queryByText(/Pace target/)).toBeNull();
    expect(screen.queryByText(/remaining/)).toBeNull();
    expect(screen.getByText(/per selling day reaches your goal · 5 selling days to go/)).toBeInTheDocument();
  });

  it("opens a brand-new producer on their first policy, never on $0 or empty tiles", () => {
    facts.data = { ...producerWorkspaceFixture(), production_ap: 0, production_deals: 0 };
    mount();
    expect(screen.getByText("Your first posted policy starts this bar.")).toBeInTheDocument();
    expect(screen.queryByText(/\$0\b/)).toBeNull();
    expect(screen.queryByLabelText("Personal production goal progress")).toBeNull();
    expect(screen.queryByText("Personal policies posted")).toBeNull();
  });

  it("shows carrier tiles once there is real carrier evidence", () => {
    facts.data = { ...producerWorkspaceFixture(), carrier: { ...producerWorkspaceFixture().carrier, covered_policies: 3, in_force_month_ap: 2400, active_90d_policies: 2, paid_ap: 1200 } };
    mount();
    expect(screen.getByText("Carrier in force · written this month")).toBeInTheDocument();
    expect(screen.getByText(/Payment confirmed: \$1,200/)).toBeInTheDocument();
    expect(screen.getByText("Active after 90 days")).toBeInTheDocument();
  });

  it("keeps unsaved selling days during a production refresh and disables an unchanged save", () => {
    const view = mount();
    fireEvent.click(screen.getByText(/Selling schedule ·/));
    expect(screen.getByRole("button", { name: "Save schedule" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Sat" }));
    expect(screen.getByRole("button", { name: "Sat" })).toHaveAttribute("aria-pressed", "true");
    facts.data = { ...producerWorkspaceFixture(), production_ap: 6000 };
    view.rerender(<QueryClientProvider client={new QueryClient()}><MemoryRouter><ProducerWorkspaceCard agentId="producer-a" /></MemoryRouter></QueryClientProvider>);
    expect(screen.getByRole("button", { name: "Sat" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Save schedule" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Sat" }));
    expect(screen.getByRole("button", { name: "Save schedule" })).toBeDisabled();
  });
});
