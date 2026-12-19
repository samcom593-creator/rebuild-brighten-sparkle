import { render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TrainingCallAudit } from "@/components/calltraining/TrainingCallAudit";

const auth = vi.hoisted(() => ({ isManager: false, canView: false }));
const rpc = vi.hoisted(() => vi.fn());
const scorecardProps = vi.hoisted(() => [] as Array<{ benchmark: unknown; leader?: boolean }>);
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "agent" }, isManager: auth.isManager }) }));
vi.mock("@/hooks/useSoldCallKeys", () => ({ useCanViewSoldCalls: () => ({ canView: auth.canView, ready: true }) }));
vi.mock("@/lib/looseSupabase", () => ({ looseSupabase: { rpc } }));
vi.mock("@/components/calltraining/TrainingCallSources", () => ({
  TrainingAssignmentCoverage: () => null, TrainingCallSources: () => null, TrainingLeadCallEvidence: () => null,
}));
vi.mock("@/components/calltraining/TrainingScorecard", () => ({
  TrainingScorecard: (props: { benchmark: unknown; leader?: boolean }) => { scorecardProps.push(props); return <p>scorecard</p>; },
}));

const row = {
  agent_id: "a1", agent_name: "Agent", active_days: 1, calls: 40, calls_today: 0, calls_per_day: 40, unique_numbers_per_day: 30,
  presentations: 2, presentations_today: 0, presentations_per_day: 2, presentation_sales: 0, sales: 0, close_pct: null,
  unknown_duration: 0, rounded_five: 0, days: [], results: [], unique_numbers: 30, missing_phone: 0, numeric_durations: 40,
  avg_recorded_seconds: 60, avg_presentation_seconds: 400,
};
const benchmark = { agents: 30, calls_per_day: 150, unique_numbers_per_day: 120, presentations_per_day: 9, presentations: 500, presentation_sales: 150, close_pct: 30 };

function renderAudit(rows: unknown[]) {
  rpc.mockResolvedValue({ data: { from_day: "2026-12-12", through_day: "2026-12-18", last_import_at: null, benchmark, rows }, error: null });
  return render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><TrainingCallAudit /></MemoryRouter></QueryClientProvider>);
}

describe("My call audit", () => {
  beforeEach(() => { scorecardProps.length = 0; auth.isManager = false; auth.canView = false; });

  it("never hands an agent's scorecard the agency benchmark", async () => {
    renderAudit([row]);
    expect(await screen.findByText("scorecard")).toBeVisible();
    expect(scorecardProps.at(-1)).toMatchObject({ benchmark: null, leader: false });
    expect(screen.queryByText("Call evidence and data gaps")).not.toBeInTheDocument();
    expect(screen.getByLabelText("Call audit")).toHaveTextContent("A presentation is a dialer call recorded at more than five minutes.");
  });

  it("keeps the benchmark for a manager", async () => {
    auth.isManager = true;
    renderAudit([row]);
    expect(await screen.findByText("scorecard")).toBeVisible();
    expect(scorecardProps.at(-1)).toMatchObject({ benchmark, leader: true });
    expect(screen.getByText("Call evidence and data gaps")).toBeInTheDocument();
  });

  it("an agent with no linked calls gets a working Support Desk link, not a ReadyMode login check", async () => {
    renderAudit([]);
    expect(await screen.findByRole("link", { name: "Open Support Desk" })).toHaveAttribute("href", "/dashboard/help?tab=desk");
    expect(screen.getByLabelText("Call audit").textContent).not.toMatch(/ready\s*mode/i);
  });
});
