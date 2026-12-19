import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { hubReviewLessonId, type HubCourseItem } from "@/lib/apexResourcesHub";

const read = (p: string) => readFileSync(resolve(__dirname, "../../..", p), "utf8");

const lesson = (id: string): HubCourseItem => ({ id, kind: "lesson", title: id });
const quiz = (id: string): HubCourseItem => ({ id, kind: "quiz", title: id, pass: 0.8, questions: [] });

describe("hubReviewLessonId: an out-of-tries quiz always has a lesson to go back to", () => {
  it("picks the nearest lesson before the quiz (Vet Training Course shape)", () => {
    expect(hubReviewLessonId([lesson("l-mrjatqvx"), quiz("q-mrjawxsx")], 1)).toBe("l-mrjatqvx");
    expect(hubReviewLessonId([lesson("a"), quiz("q1"), lesson("b"), quiz("q2")], 3)).toBe("b");
  });

  it("falls back to the first lesson, then to the course page", () => {
    expect(hubReviewLessonId([quiz("q1"), lesson("a")], 0)).toBe("a");
    expect(hubReviewLessonId([quiz("q1")], 0)).toBeNull();
  });
});

describe("the exhausted hub quiz is never a dead end (Sam, 2026-12-18)", () => {
  const src = read("src/pages/TrainingHubCourse.tsx");

  it("offers Review the lesson and Message support, both when it opens exhausted and right after the last try", () => {
    expect(src).toContain("Review the lesson");
    expect(src).toContain('<Link to="/dashboard/help?tab=desk">Message support</Link>');
    expect(src).toContain("return <QuizNextSteps onReviewLesson={onReviewLesson} />;");
    expect(src).toContain("{outOfTries && <QuizNextSteps onReviewLesson={onReviewLesson} />}");
    expect(src).not.toMatch(/You've used all \{MAX_QUIZ_ATTEMPTS\} attempts for this quiz\.<\/GlassCard>/);
  });

  it("does not promise a reset that hub quizzes cannot get", () => {
    const panel = src.slice(src.indexOf("function QuizNextSteps"), src.indexOf("function HubQuiz"));
    expect(panel).not.toMatch(/reset|another try|more tries/i);
  });

  it("the help desk tab it links to exists", () => {
    expect(read("src/App.tsx")).toContain('<Route path="/dashboard/help" element={<ProtectedRoute><HelpCenter /></ProtectedRoute>} />');
    expect(read("src/pages/HelpCenter.tsx")).toContain('searchParams.get("tab") === "desk"');
  });
});
