import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { TrainingScorecard, type ScorecardRow } from "@/components/calltraining/TrainingScorecard";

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

function scorecard(rows: ScorecardRow[], team = false) {
  return render(
    <MemoryRouter>
      <TrainingScorecard rows={rows} team={team} benchmark={null} fromDay="2026-11-28" throughDay="2026-11-30" />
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
    expect(screen.getByText("15 · 100%")).toBeVisible();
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

it("checks missing outcomes before suggesting a closing drill", () => {
  scorecard([{ ...agent, presentation_sales: 0, results: [{ result: "Not Available", presentations: 20, calls: 20 }] }]);
  expect(screen.getByText("Check presentation results")).toBeVisible();
  expect(screen.queryByLabelText("Extra presentations per dialing day")).toBeNull();
});

it("compares complete weeks and excludes the current day", () => {
  const days = ["2026-11-16", "2026-11-23", "2026-11-30"].map((day, i) =>
    ({ day, calls: 100, presentations: [5, 15, 50][i], unique_numbers: 80, sales: 0 }));
  render(<MemoryRouter><TrainingScorecard rows={[{ ...agent, days }]} team={false} benchmark={null} fromDay="2026-11-01" throughDay="2026-11-30" /></MemoryRouter>);
  expect(screen.getByText(/Up 10 percentage points/)).toBeVisible();
});
