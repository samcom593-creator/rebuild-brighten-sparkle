import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { describe, expect, it, vi } from "vitest";
import { PersonalTrainingBreakdown } from "@/components/training/PersonalTrainingBreakdown";

// A new hire on day one: a linked agent with nothing posted and nothing reviewed yet.
let feed: Record<string, unknown> = {};
vi.mock("@/hooks/useAgentMomentum", () => ({ useAgentMomentum: () => feed }));

const momentum = (over: Record<string, unknown>) => ({
  isLoading: false,
  isError: false,
  isSuccess: true,
  error: null,
  refetch: vi.fn(),
  data: {
    has_agent: true, deals_today: 0, deals_7d: 0, licensed_hires_today: 0, licensed_hire_goal: 2,
    goal: 0, ap_target: 0, ap_today: 0, streak: 0, personal_deal_goal: 3, review_goal: 3, focus: "training",
    reviews_today: 0, review_points_week: 0, reviewed_call_ids: [], best_day_deals: 0, previous_best_day_deals: 0,
    ...over,
  },
});

const renderIt = (progress?: { course_id: string; item_id: string; kind: string; passed: boolean | null }[]) =>
  render(<MemoryRouter><PersonalTrainingBreakdown progress={progress} /></MemoryRouter>);

describe("My progress shows training facts only, and only wins (Sam, 2026-12-18)", () => {
  it("never shows a new hire $0, 0 / N or production and recruiting counts", () => {
    feed = momentum({});
    const { container } = renderIt([]);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/\$0|0 \/ \d|premium|posted deals|licensed hires/i);
    expect(screen.getByText(/Your wins land here/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Keep training" }).getAttribute("href")).toBe("/dashboard/training/library?tab=path");
  });

  it("shows each training fact once it is above zero, with no goal fraction", () => {
    feed = momentum({ reviews_today: 2, review_points_week: 15 });
    renderIt([
      { course_id: "c", item_id: "l1", kind: "lesson", passed: null },
      { course_id: "c", item_id: "q1", kind: "quiz", passed: false },
    ]);
    expect(screen.getByText("Lessons completed").nextSibling?.textContent).toBe("1");
    expect(screen.getByText("Calls reviewed today").nextSibling?.textContent).toBe("2");
    expect(screen.queryByText("Quizzes passed")).toBeNull();
  });

  it("keeps production and recruiting fields out of the source", () => {
    const src = readFileSync(resolve(__dirname, "../../../src/components/training/PersonalTrainingBreakdown.tsx"), "utf8");
    expect(src).not.toMatch(/ap_today|deals_today|deals_7d|licensed_hires_today|personal_deal_goal|review_goal|currency/);
  });
});
