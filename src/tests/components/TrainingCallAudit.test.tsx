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

  // PersonalAudit is the real component here: only the scorecard and the source panels are mocked.
  const lossRow = {
    ...row,
    missing_phone: 7,
    results: [{ result: "I Give Up", calls: 70, presentations: 1 }, { result: "Do Not Call", calls: 58, presentations: 0 }],
    days: [
      { day: "2026-12-16", calls: 40, unique_numbers: 30, presentations: 0, sales: 0 },
      { day: "2026-12-17", calls: 55, unique_numbers: 41, presentations: 2, sales: 0 },
    ],
  };

  it("an agent's daily records show no disposition losses, no data gaps and no zero cells", async () => {
    renderAudit([lossRow]);
    expect(await screen.findByText("Your dialing days")).toBeInTheDocument();
    const card = screen.getByLabelText("Call audit");
    expect(card.textContent).not.toMatch(/Gave up|Do not call|Not Available|Phone data unavailable|Call results/i);
    expect(screen.queryByRole("columnheader", { name: "Sales" })).not.toBeInTheDocument();
    expect(screen.getByRole("columnheader", { name: "Presentations" })).toBeInTheDocument();
    const firstDay = screen.getByText("Dec 16").closest("tr");
    expect(firstDay?.textContent).not.toMatch(/\b0\b/);
    expect(screen.getByText("Dec 17").closest("tr")).toHaveTextContent("2");
  });

  it("a manager still sees every result and the phone-data note", async () => {
    auth.isManager = true;
    renderAudit([lossRow]);
    expect(await screen.findByText("Call results and daily records")).toBeInTheDocument();
    expect(screen.getByText("Gave up")).toBeInTheDocument();
    expect(screen.getByText("Do not call")).toBeInTheDocument();
    expect(screen.getByLabelText("Call audit")).toHaveTextContent("Phone data unavailable for 7 calls");
    expect(screen.getByRole("columnheader", { name: "Sales" })).toBeInTheDocument();
  });

  it("an agent with no linked calls gets a working Support Desk link, not a ReadyMode login check", async () => {
    renderAudit([]);
    expect(await screen.findByRole("link", { name: "Open Support Desk" })).toHaveAttribute("href", "/dashboard/help?tab=desk");
    expect(screen.getByLabelText("Call audit").textContent).not.toMatch(/ready\s*mode/i);
  });
});
