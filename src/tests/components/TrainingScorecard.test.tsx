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

function scorecard(rows: ScorecardRow[], team = false, leader = false) {
  return render(
    <MemoryRouter>
      <TrainingScorecard rows={rows} team={team} leader={leader} benchmark={null} fromDay="2026-11-28" throughDay="2026-11-30" />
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
  scorecard([{ ...agent, presentation_sales: 0, results: [{ result: "Not Available", presentations: 20, calls: 20 }] }], false, true);
  expect(screen.getByText("Check presentation results")).toBeVisible();
  expect(screen.queryByLabelText("Extra presentations per dialing day")).toBeNull();
});

it("gives an agent with missing outcomes one positive next step, never a data check", () => {
  const view = scorecard([{ ...agent, presentation_sales: 0, results: [{ result: "Not Available", presentations: 20, calls: 20 }] }]);
  expect(screen.getByText("Log the result after every call")).toBeVisible();
  expect(screen.getByRole("link", { name: "Watch top calls" })).toHaveAttribute("href", "/dashboard/training/library?tab=calls");
  expect(view.container.textContent).not.toMatch(/Check presentation results|Verify the recording|without a sale/);
  expect(screen.queryByLabelText("Extra presentations per dialing day")).toBeNull();
});

it("never turns call timing into an agent's coaching action", () => {
  scorecard([{ ...agent, unknown_duration: 40 }]);
  expect(screen.queryByText("Check call timing")).toBeNull();
  expect(screen.getByText("Next coaching action")).toBeVisible();
});

it("compares complete weeks and excludes the current day", () => {
  const days = ["2026-11-16", "2026-11-23", "2026-11-30"].map((day, i) =>
    ({ day, calls: 100, presentations: [5, 15, 50][i], unique_numbers: 80, sales: 0 }));
  render(<MemoryRouter><TrainingScorecard rows={[{ ...agent, days }]} team={false} benchmark={null} fromDay="2026-11-01" throughDay="2026-11-30" /></MemoryRouter>);
  expect(screen.getByText(/Up 10 percentage points/)).toBeVisible();
});

const weeksOf = (presentations: number[]) => ["2026-11-16", "2026-11-23", "2026-11-30"].map((day, i) =>
  ({ day, calls: 100, presentations: presentations[i], unique_numbers: 80, sales: 0 }));
const trend = (presentations: number[], leader = false) => render(<MemoryRouter><TrainingScorecard leader={leader}
  rows={[{ ...agent, days: weeksOf(presentations) }]} team={false} benchmark={null} fromDay="2026-11-01" throughDay="2026-11-30" /></MemoryRouter>);

it("shows an agent the two-week trend only when it is up, and never a week with no presentations", () => {
  const down = trend([15, 5, 50]);
  expect(down.container.textContent).not.toMatch(/Two complete weeks|Compare lead mix/);
  down.unmount();
  const fromZero = trend([0, 15, 50]);
  expect(screen.getByText(/Up 15 percentage points/)).toBeVisible();
  expect(fromZero.container.textContent).not.toMatch(/From Nov 16|\b0 of 100 calls/);
});

it("keeps the full two-week comparison for a leader", () => {
  trend([15, 5, 50], true);
  expect(screen.getByText(/Compare lead mix/)).toBeVisible();
  expect(screen.getByText("From Nov 23 · 5 of 100 calls · 5%")).toBeVisible();
});

it("shows the agency benchmark to a leader only", () => {
  const benchmark = { agents: 6, calls_per_day: 150, unique_numbers_per_day: 120, presentations_per_day: 12, presentations: 60, presentation_sales: 10, close_pct: 16.7 };
  const view = render(<MemoryRouter><TrainingScorecard rows={[agent]} team={false} benchmark={benchmark} fromDay="2026-11-28" throughDay="2026-11-30" /></MemoryRouter>);
  expect(view.container.textContent).not.toMatch(/agency average/);
  view.unmount();
  render(<MemoryRouter><TrainingScorecard leader rows={[agent]} team={false} benchmark={benchmark} fromDay="2026-11-28" throughDay="2026-11-30" /></MemoryRouter>);
  expect(screen.getByText("Your numbers vs. the agency average")).toBeVisible();
});
