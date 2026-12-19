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
    // An agent's empty days are silent bars: no "0 calls" button, title or caption.
    expect(screen.queryByRole("button", { name: /\b0 calls/ })).not.toBeInTheDocument();
    expect(screen.queryByTitle(/\b0 calls/)).not.toBeInTheDocument();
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

  it("leaders can still inspect an empty day", () => {
    scorecard([agent], false, { leader: true });
    fireEvent.click(screen.getByRole("button", { name: "Nov 30, 0 calls" }));
    expect(screen.getByText("Nov 30 · 0 calls")).toBeVisible();
  });

  it("an agent never sees the ambiguous-duration data-gap note; a leader does", () => {
    const gappy = { ...agent, unknown_duration: 3, rounded_five: 1 };
    const { unmount } = scorecard([gappy]);
    expect(screen.queryByText(/ambiguous or missing duration/)).not.toBeInTheDocument();
    unmount();
    scorecard([gappy], false, { leader: true });
    expect(screen.getByText(/4 calls have ambiguous or missing duration/)).toBeVisible();
  });

  it("a metric the new linked row cannot chart falls back to calls instead of reading 0 sales", () => {
    const quiet: ScorecardRow = { ...agent, agent_id: "two", sales: 0, presentation_sales: 0, close_pct: null,
      days: [{ day: "2026-11-28", calls: 50, unique_numbers: 40, presentations: 4, sales: 0 }] };
    const ui = (row: ScorecardRow) => (
      <MemoryRouter><TrainingScorecard rows={[row]} team={false} benchmark={null} fromDay="2026-11-28" throughDay="2026-11-30" /></MemoryRouter>
    );
    const { rerender, container } = render(ui(agent));
    fireEvent.change(screen.getByLabelText("Chart metric"), { target: { value: "sales" } });
    expect(screen.getByText("Nov 28 · 7 sales")).toBeVisible();
    rerender(ui(quiet));
    expect((screen.getByLabelText("Chart metric") as HTMLSelectElement).value).toBe("calls");
    expect(screen.getByText("Nov 28 · 50 calls")).toBeVisible();
    expect(container.textContent).not.toMatch(/\b0 sales/);
  });

  it("never offers an extra-presentation choice that projects about 0 additional sales", () => {
    // 2 dialing days, 1 sale on 50 presentations: 1/day projects 0.04, 2/day 0.08, 3/day 0.12.
    const slow = { ...agent, presentations: 50, presentation_sales: 1, sales: 1 };
    const { container } = scorecard([slow]);
    const options = Array.from((screen.getByLabelText("Extra presentations per dialing day") as HTMLSelectElement).options).map((o) => o.value);
    expect(options).toEqual(["2", "3"]);
    expect(screen.getByText("0.1 additional sales")).toBeVisible();
    expect(container.textContent).not.toMatch(/about 0 additional sales/);
    const { container: none } = scorecard([{ ...slow, presentations: 400 }]);
    expect(none.textContent).not.toMatch(/additional sales/);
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
