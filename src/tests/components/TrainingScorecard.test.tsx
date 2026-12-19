import { readFileSync } from "node:fs";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TrainingScorecard, type ScorecardBenchmark, type ScorecardRow } from "@/components/calltraining/TrainingScorecard";

const agent: ScorecardRow = {
  agent_id: "one",
  agent_name: "First agent",
  active_days: 2,
  calls: 200,
  calls_today: 0,
  calls_per_day: 100,
  unique_numbers_per_day: 90,
  presentations: 20,
  presentations_today: 0,
  presentations_per_day: 10,
  presentation_sales: 5,
  sales: 7,
  close_pct: 25,
  unknown_duration: 0,
  rounded_five: 0,
  days: [{ day: "2026-11-28", calls: 200, unique_numbers: 180, presentations: 20, sales: 7 }],
  results: [{ result: "Callback", calls: 15, presentations: 15 }],
};

const agency: ScorecardBenchmark = {
  agents: 40, calls_per_day: 180, unique_numbers_per_day: 150, presentations_per_day: 12, presentations: 900, presentation_sales: 300, close_pct: 33,
};

function scorecard(rows: ScorecardRow[], team = false, opts: { leader?: boolean; benchmark?: ScorecardBenchmark | null } = {}) {
  return render(
    <MemoryRouter>
      <TrainingScorecard rows={rows} team={team} benchmark={opts.benchmark ?? null} leader={opts.leader}
        fromDay="2026-11-28" throughDay="2026-11-30" />
    </MemoryRouter>,
  );
}

describe("Training scorecard", () => {
  it("shows same-call conversion and changes the selected daily metric and planning scenario", () => {
    scorecard([agent]);
    expect(screen.getByText("25%")).toBeVisible();
    expect(screen.getByText("5 sales on 20 confirmed presentations")).toBeVisible();
    expect(screen.getByText("2 on other calls")).toBeVisible();
    expect(screen.getByRole("button", { name: "Nov 30, 0 calls" })).toBeVisible();
    fireEvent.change(screen.getByLabelText("Chart metric"), { target: { value: "presentations" } });
    fireEvent.click(screen.getByRole("button", { name: "Nov 28, 20 presentations" }));
    expect(screen.getByText("Nov 28 · 20 presentations")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Extra presentations per dialing day"), { target: { value: "3" } });
    expect(screen.getByText("1.5 additional sales")).toBeVisible();
  });

  it("never measures an agent against the agency, even if a benchmark reaches the card (Sam 2026-12-18)", () => {
    const { container } = scorecard([agent], false, { benchmark: agency });
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/agency|fewer|behind|without a sale|did not close|stalled/i);
    expect(screen.queryByText("15 · 100%")).not.toBeInTheDocument();
    // Below the agency on calls and close rate, the agent still gets one goal-forward action.
    expect(screen.getByText("Next coaching action")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Sharpen the next-step ask" })).toBeVisible();
  });

  it("keeps the agency benchmark and the non-closing results for leaders", () => {
    scorecard([agent], false, { leader: true, benchmark: agency });
    expect(screen.getByRole("heading", { name: "Your numbers vs. the agency average" })).toBeVisible();
    expect(screen.getByText("15 · 100%")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Practice the close" })).toBeVisible();
  });

  it("does not project zero additional sales or quote a closed-of count when nothing has closed yet", () => {
    const { container } = scorecard([{ ...agent, presentation_sales: 0, close_pct: 0, sales: 0 }]);
    expect(screen.queryByLabelText("Extra presentations per dialing day")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Practice the close" })).toBeVisible();
    expect(container.textContent).not.toMatch(/You closed 0|0 additional sales/);
  });

  it("a new agent's card shows only what they have done: no zero tiles, 0% bars or 0 today", () => {
    const fresh: ScorecardRow = {
      ...agent, calls: 35, calls_per_day: 35, presentations: 0, presentations_per_day: 0, presentation_sales: 0, sales: 0, close_pct: null,
      days: [{ day: "2026-11-29", calls: 35, unique_numbers: 30, presentations: 0, sales: 0 }], results: [{ result: "Callback", calls: 35, presentations: 0 }],
    };
    const { container } = scorecard([fresh]);
    const text = container.textContent ?? "";
    expect(screen.getByText("Dialer calls")).toBeVisible();
    expect(screen.queryByText("Presentation close rate")).not.toBeInTheDocument();
    expect(screen.queryByText("Completed Sale results")).not.toBeInTheDocument();
    expect(screen.queryByText("Conversion funnel")).not.toBeInTheDocument();
    expect(text).not.toMatch(/\b0 today|\b0%|0 on other calls|became presentations/);
    expect(screen.getByText("Nov 29 · 35 calls")).toBeVisible();
    const options = Array.from((screen.getByLabelText("Chart metric") as HTMLSelectElement).options).map((o) => o.value);
    expect(options).toEqual(["calls", "unique_numbers"]);
    expect(screen.getByRole("heading", { name: "Turn more calls into presentations" })).toBeVisible();
  });

  it("leaders keep the zero tiles and full funnel", () => {
    scorecard([{ ...agent, presentation_sales: 0, sales: 0, close_pct: 0 }], false, { leader: true });
    expect(screen.getByText("Presentation close rate")).toBeVisible();
    expect(screen.getByText("Sales on presentations")).toBeVisible();
  });

  it("source never carries the agency-delta or stalled coaching copy", () => {
    const source = readFileSync("src/components/calltraining/TrainingScorecard.tsx", "utf8");
    expect(source).not.toMatch(/fewer calls per dialing day than the agency/);
    expect(source).not.toMatch(/presentations without a sale/);
    expect(source).not.toMatch(/stalled/i);
    expect(source).toMatch(/personal && leader && benchmark && <Benchmarks/);
  });

  it("uses pooled presentation conversion and leaves unlinked calls in group totals only", () => {
    scorecard([
      agent,
      { ...agent, agent_id: "two", agent_name: "Second agent", calls: 60, presentations: 5, presentation_sales: 0, sales: 0 },
      { ...agent, agent_id: null, agent_name: "Unmapped", calls: 1000, presentations: 0, presentation_sales: 0, sales: 0 },
    ], true);
    expect(screen.getByText("20%")).toBeVisible();
    expect(screen.queryByText("Unmapped")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Rank by"), { target: { value: "calls" } });
    expect(within(screen.getByText("First agent").closest("li")!).getByText("200")).toBeVisible();
    expect(screen.queryByLabelText("Chart metric")).not.toBeInTheDocument();
  });
});
