import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { LiveRankMovement } from "@/components/leaderboard/Standing";

describe("live sales rank movement", () => {
  it("compares updates for an agent within the same window and resets on a new window", () => {
    const { rerender } = render(<LiveRankMovement key="week" rank={4} />);
    expect(screen.queryByLabelText(/since the last rank change/)).toBeNull();

    rerender(<LiveRankMovement key="week" rank={2} />);
    expect(screen.getByLabelText(/Up 2 places since the last rank change/)).toBeVisible();
    rerender(<LiveRankMovement key="week" rank={2} />);
    expect(screen.getByLabelText(/Up 2 places/)).toBeVisible();
    rerender(<LiveRankMovement key="week" rank={3} />);
    expect(screen.getByLabelText(/Down 1 place since the last rank change/)).toBeVisible();

    rerender(<LiveRankMovement key="month" rank={1} />);
    expect(screen.queryByLabelText(/since the last rank change/)).toBeNull();
  });
});
