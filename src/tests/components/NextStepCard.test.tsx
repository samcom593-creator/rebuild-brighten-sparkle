import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NextStepRow } from "@/hooks/useNextStep";

const facts = vi.hoisted(() => ({ data: undefined as NextStepRow | undefined, isLoading: false }));
vi.mock("@/hooks/useNextStep", () => ({ useNextStep: () => facts }));
import { NextStepCard } from "@/components/dashboard/NextStepCard";

const stalled = (): NextStepRow => ({
  person_type: "agent", application_id: null, agent_id: "agent-a", first_name: "Synthetic", last_name: "Agent",
  stage_key: "licensing", stage_display_name: "Licensing", next_action_label: "Book your state exam",
  next_action_url: "/get-licensed", stage_entered_at: "2026-11-01T00:00:00Z", sla_due_at: "2026-11-05T00:00:00Z",
  is_stalled: true, days_in_stage: 48, icon_name: "compass", color_hex: "teal", dashboard_section: "home",
  order_index: 3, total_stages: 19, percent_complete: 16,
  completed_stages: [{ key: "applied", name: "Applied", order: 1 }, { key: "contacted", name: "Contacted", order: 2 }],
  upcoming_stages: [{ key: "licensing", name: "Licensing", order: 3 }, { key: "contracted", name: "Contracted", order: 4 }],
  candidate_message_template: null,
});
const mount = () => render(<MemoryRouter><NextStepCard agent_id="agent-a" /></MemoryRouter>);

beforeEach(() => { facts.data = stalled(); facts.isLoading = false; });

describe("Home next-step card", () => {
  it("shows a stalled agent only the next action and progress, never an overdue clock", () => {
    mount();
    expect(screen.getByRole("heading", { name: "Next: Book your state exam" })).toBeInTheDocument();
    expect(screen.getByText("16%")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /Book your state exam/ })).toHaveAttribute("href", "/get-licensed");
    expect(screen.queryByText(/Overdue/)).toBeNull();
    expect(screen.queryByText(/in stage/)).toBeNull();
    expect(screen.queryByText(/Deadline/)).toBeNull();
    expect(screen.getByText(/See the full path · 2 done · 1 ahead/)).toBeInTheDocument();
  });

  it("never prints 0% or 0 done for someone at the very start", () => {
    facts.data = { ...stalled(), percent_complete: 0, completed_stages: [], order_index: 1 };
    mount();
    expect(screen.queryByText("0%")).toBeNull();
    expect(screen.queryByText(/0 done/)).toBeNull();
    expect(screen.getByText(/See the full path · 1 ahead/)).toBeInTheDocument();
  });

  it("keeps stall styling and clocks out of the agent card source", () => {
    const src = readFileSync(resolve(__dirname, "../../components/dashboard/NextStepCard.tsx"), "utf8");
    for (const banned of ["Overdue", "in stage", "is_stalled", "destructive", "rose-", "AlertTriangle", "days_in_stage"]) {
      expect(src).not.toContain(banned);
    }
  });
});
