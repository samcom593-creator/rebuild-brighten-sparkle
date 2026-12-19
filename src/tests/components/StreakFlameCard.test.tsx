import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { producerWorkspaceFixture } from "@/tests/helpers/producerWorkspaceFixture";

vi.mock("@/hooks/useProducerWorkspace", () => ({ useProducerWorkspace: () => ({ data: undefined, isError: false }) }));
import { StreakFlameCard } from "@/components/agent/StreakFlameCard";

const noSales = () => {
  const d = producerWorkspaceFixture();
  return { ...d, days: d.days.map((day) => ({ ...day, production_ap: 0, deals: 0 })) };
};

describe("production streak card", () => {
  it("never prints a zero streak or a zero best for a producer who has not sold yet", () => {
    render(<StreakFlameCard workspace={noSales()} />);
    expect(screen.getByText("Your streak starts with today's first deal.")).toBeInTheDocument();
    expect(screen.queryByText(/^0 selling-day/)).toBeNull();
    expect(screen.queryByText(/Best in the last 180 days: 0/)).toBeNull();
  });

  it("points a rest day at the next selling day", () => {
    render(<StreakFlameCard workspace={{ ...noSales(), today: "2026-11-22" }} />);
    expect(screen.getByText("Your streak starts on your next selling day.")).toBeInTheDocument();
  });

  it("celebrates a live streak with the best run", () => {
    render(<StreakFlameCard workspace={producerWorkspaceFixture()} />);
    expect(screen.getByText("2 selling-day production streak")).toBeInTheDocument();
    expect(screen.getByText(/Today is still open\. Best in the last 180 days: 2 selling days\./)).toBeInTheDocument();
  });
});
