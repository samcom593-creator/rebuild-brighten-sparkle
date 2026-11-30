import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CallLabReport from "@/pages/CallLabReport";

const fixtures = vi.hoisted(() => ({ report: vi.fn(), events: vi.fn() }));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    from: () => ({ select: () => ({ eq: () => ({
      maybeSingle: fixtures.report,
      order: () => ({ limit: fixtures.events }),
    }) }) }),
  },
}));

const session = {
  id: "call-id", status: "complete", scenario_id: "practice", duration_ms: 1000,
  created_at: "2026-11-30T19:00:00Z", provider: "demo",
  scenario_snapshot: { title: "Practice call", persona: { name: "Prospect" }, objections: [], rubric: {} },
};
const scorecard = {
  overallScore: 90, passState: "pass", confidence: "high", verdict: "Good discovery.", evidenceCoverage: 1,
  dimensions: [], objectionScores: {}, gates: [], criticalFailures: [], coachingItems: [],
  coaching: { strongestBehavior: "Discovery", highestLeverageCorrection: "Follow up", recommendedDrill: { title: "Next step", objective: "Set a time", sourceObjectionVersionId: null } },
  metrics: { agent: { wordsPerMinute: null, longestTurnMs: null, longestTurnId: null }, talkRatioAgent: null, fillersPerMinute: null, responseLatencyMs: { median: null }, interruptionsByAgent: 0, confidence: "high" },
  evaluator: "demo",
};
const event = { event_id: "turn-event", type: "transcript.final", payload: { turnId: "turn-one", speaker: "agent", text: "Thanks for taking my call.", startMs: 0, endMs: 1000 } };

function renderReport() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>
    <MemoryRouter initialEntries={["/dashboard/call-lab/report/call-id"]}>
      <Routes><Route path="/dashboard/call-lab/report/:id" element={<CallLabReport />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>);
}

beforeEach(() => {
  fixtures.report.mockReset();
  fixtures.events.mockReset();
});

describe("Call Lab report transcript", () => {
  it("keeps a saved score visible and recovers a failed transcript request", async () => {
    fixtures.report.mockResolvedValue({ data: { ...session, scorecard }, error: null });
    fixtures.events.mockResolvedValueOnce({ data: null, error: { message: "network timeout" } })
      .mockResolvedValueOnce({ data: [event], error: null });
    renderReport();
    expect(await screen.findByText("Good discovery.")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("The transcript couldn’t load.");
    fireEvent.click(screen.getByRole("button", { name: "Retry transcript" }));
    expect(await screen.findByText("Thanks for taking my call.")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("shows a saved transcript before a score exists", async () => {
    fixtures.report.mockResolvedValue({ data: { ...session, scorecard: null }, error: null });
    fixtures.events.mockResolvedValue({ data: [event], error: null });
    renderReport();
    expect(await screen.findByText("Not scored yet")).toBeInTheDocument();
    expect(screen.getByRole("log", { name: "Saved transcript" })).toHaveTextContent("Thanks for taking my call.");
  });

  it("shows an accurate empty state after a successful read with no turns", async () => {
    fixtures.report.mockResolvedValue({ data: { ...session, scorecard: null }, error: null });
    fixtures.events.mockResolvedValue({ data: [], error: null });
    renderReport();
    expect(await screen.findByText("No transcript turns were saved for this call.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Retry transcript" })).not.toBeInTheDocument();
  });
});
