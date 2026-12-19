import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LiveRankMovement, ProductionTrack, RankMovement } from "@/components/leaderboard/Standing";

describe("live sales rank movement", () => {
  it("compares updates for an agent within the same window and resets on a new window", () => {
    const { rerender } = render(<LiveRankMovement key="week" rank={4} />);
    expect(screen.queryByLabelText(/since the last rank change/)).toBeNull();

    rerender(<LiveRankMovement key="week" rank={2} />);
    expect(screen.getByLabelText(/Up 2 places since the last rank change/)).toBeVisible();
    rerender(<LiveRankMovement key="week" rank={2} />);
    expect(screen.getByLabelText(/Up 2 places/)).toBeVisible();
    // Sam 2026-12-18: a drop is never drawn on an agent-visible board.
    rerender(<LiveRankMovement key="week" rank={3} />);
    expect(screen.queryByLabelText(/Down 1 place/)).toBeNull();
    expect(document.querySelector('[data-direction="down"]')).toBeNull();

    rerender(<LiveRankMovement key="month" rank={1} />);
    expect(screen.queryByLabelText(/since the last rank change/)).toBeNull();
  });
});

describe("leaders-only boards", () => {
  it("draw a drop only when asked, and the production track never states a percent of the leader", () => {
    const { container, rerender } = render(<RankMovement rank={5} priorRank={2} />);
    expect(container.textContent).toBe("");
    rerender(<RankMovement showDown rank={5} priorRank={2} />);
    expect(screen.getByLabelText(/Down 3 places from the prior period/)).toBeVisible();
    const track = render(<ProductionTrack premium={10} leader={100} />);
    expect(track.container.innerHTML).not.toMatch(/%\s*of the leading producer/);
  });
});
