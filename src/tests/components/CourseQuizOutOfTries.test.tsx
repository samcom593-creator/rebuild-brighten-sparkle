import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CourseQuiz } from "@/components/course/CourseQuiz";

vi.mock("@/components/dashboard/ConfettiCelebration", () => ({ ConfettiCelebration: () => null }));
const questions = [{ id: "q", module_id: "m", question: "Which answer?", options: ["Correct", "Incorrect"], correct_answer: 0, explanation: null, order_index: 1 }];
afterEach(() => vi.useRealTimers());

// The last allowed try (attempts already at 3 of 4), answered wrong.
async function failLastTry(extra: Partial<React.ComponentProps<typeof CourseQuiz>> = {}) {
  vi.useFakeTimers();
  render(
    <CourseQuiz questions={questions} passThreshold={80} attempts={3} onSubmit={vi.fn().mockResolvedValue(true)} onRetry={vi.fn()} {...extra} />,
  );
  fireEvent.click(screen.getByRole("radio", { name: "Incorrect" }));
  fireEvent.click(screen.getByRole("button", { name: "Finish Quiz" }));
  await act(async () => { vi.advanceTimersByTime(1500); });
}

describe("CourseQuiz out of tries", () => {
  it("keeps the manager-reset note by default (onboarding modules can be reset)", async () => {
    await failLastTry();
    expect(screen.getByText(/Attempt 4 of 4/)).toBeInTheDocument();
    expect(screen.getByText(/Ask your manager to reset this module/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Try Again/ })).not.toBeInTheDocument();
  });

  it("promises no reset when the caller passes null (Training Hub quizzes have none)", async () => {
    await failLastTry({ outOfTriesMessage: null });
    expect(screen.getByText(/Attempt 4 of 4/)).toBeInTheDocument();
    expect(screen.queryByText(/Ask your manager/)).not.toBeInTheDocument();
    expect(screen.queryByText(/reset/i)).not.toBeInTheDocument();
  });

  it("renders the caller's own next steps in place of the note", async () => {
    await failLastTry({ outOfTriesMessage: <p>Review the lesson</p> });
    expect(screen.getByText("Review the lesson")).toBeInTheDocument();
    expect(screen.queryByText(/Ask your manager/)).not.toBeInTheDocument();
  });
});
