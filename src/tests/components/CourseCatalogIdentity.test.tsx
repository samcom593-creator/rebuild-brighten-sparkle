import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import CourseCatalog from "@/pages/CourseCatalog";
import { RequiredSalesCourse } from "@/components/course/RequiredSalesCourse";
import { readSalesCourse, submitSalesQuiz, type SalesCourse, type SalesProgress } from "@/lib/requiredSalesCourse";

const { additional } = vi.hoisted(() => ({ additional: vi.fn() }));
vi.mock("@/integrations/supabase/client", () => ({ supabase: { from: () => ({ select: () => ({ eq: additional }) }) } }));
vi.mock("@/lib/requiredSalesCourse", () => ({ readSalesCourse: vi.fn(), checkpointSalesLesson: vi.fn(), submitSalesQuiz: vi.fn() }));
vi.mock("@/hooks/useAuth", () => ({ useAuth: () => ({ user: { id: "staff-with-no-agent-row" } }) }));
vi.mock("@/components/training/TrainingWorkspaceNav", () => ({ TrainingWorkspaceNav: () => <nav>Training</nav> }));
const passed: SalesProgress = { watched: true, passed: true, score: 90, position: 100, attempts: 1, retry_at: null };
const all = (completed: number): SalesCourse => ({
  modules: Array.from({ length: 6 }, (_,i) => ({
    id: String(i+1), order_index: i, title: `Module ${i+1}`, description: null, video_url: "/fixture.mp4", duration_seconds: 100, video_parts: [], poster_url: null,
    transcript_kind: "lesson-notes", learning_objectives: [], transcript_segments: [], media_has_audio: true, pass_threshold: 80,
    questions: [{ id: "question-a", question: "Which action should you take?", options: ["Confirm", "Skip"], order_index: 1 }],
    progress: i<completed ? passed : { ...passed, passed: false, score: null, attempts: 0 },
  })), passed_count: completed, complete: completed === 6,
});
function open(path = "/dashboard/training/sales-course", onComplete?: () => void) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } });
  return render(<MemoryRouter initialEntries={[path]}><QueryClientProvider client={qc}>
    {onComplete ? <RequiredSalesCourse onComplete={onComplete} /> : <CourseCatalog />}
  </QueryClientProvider></MemoryRouter>);
}
describe("required course for the signed-in account", () => {
  beforeEach(() => { vi.resetAllMocks(); additional.mockResolvedValue({ data: [], error: null }); vi.mocked(readSalesCourse).mockResolvedValue(all(5)); });
  it("credits previous passes and resumes the incomplete module for a staff login without an agent", async () => {
    open();
    expect(await screen.findByText("5 of 6 sales lessons passed.")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Module 6" })).toBeVisible();
    expect(screen.getAllByRole("button", { name: /Passed/ })).toHaveLength(5);
    expect(screen.getByRole("button", { name: "Submit quiz" })).toBeDisabled();
  });
  it("keeps shared review lessons and the standalone field-guide shortcut available", async () => {
    open("/dashboard/training/sales-course?module=2");
    expect(await screen.findByRole("heading", { name: "Module 2" })).toBeVisible();
    expect(screen.getByText("Review lesson videos")).toBeVisible();
    expect(submitSalesQuiz).not.toHaveBeenCalled();
  });
  it("links any additional active curriculum without adding it to the required six", async () => {
    additional.mockResolvedValue({ data: [{id: "1"}, {id: "future-published-module"}], error: null });
    open();
    expect(await screen.findByRole("link", {name: "Additional sales lessons"})).toHaveAttribute("href", "/dashboard/training/sales-course?curriculum=additional");
    expect(screen.getByText("5 of 6 sales lessons passed.")).toBeVisible();
  });
  it("plays the standalone guide without reading the learner's course progress", () => {
    open("/dashboard/training/sales-course#field-guide");
    const film = screen.getByLabelText("Your first Galaxy shift");
    expect(film.querySelector("track")).toHaveAttribute("kind", "captions");
    expect(film.closest("details")).toHaveAttribute("open");
    expect(readSalesCourse).not.toHaveBeenCalled();
  });
  it("keeps the gate closed during a lost grade response and retries the same submission once", async () => {
    const completed = vi.fn();
    vi.mocked(readSalesCourse).mockResolvedValueOnce(all(5)).mockResolvedValue(all(6));
    vi.mocked(submitSalesQuiz).mockRejectedValueOnce(new Error("Couldn’t confirm submission.")).mockResolvedValueOnce(passed);
    open(undefined, completed);
    fireEvent.click(await screen.findByLabelText("Confirm"));
    fireEvent.click(screen.getByRole("button", { name: "Submit quiz" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t confirm");
    expect(completed).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Retry submission" }));
    await waitFor(() => expect(completed).toHaveBeenCalledTimes(1));
    const [first, retry] = vi.mocked(submitSalesQuiz).mock.calls;
    expect(first).toEqual(["6", { "question-a": 0 }, expect.any(String)]);
    expect(retry).toEqual(first);
  });
  it("shows the server grade and cooldown after an unsuccessful quiz", async () => {
    const completed = vi.fn();
    vi.mocked(submitSalesQuiz).mockResolvedValue({ ...passed, passed: false, score: 50, retry_at: new Date(Date.now()+60000).toISOString() });
    open(undefined, completed);
    fireEvent.click(await screen.findByLabelText("Skip"));
    fireEvent.click(screen.getByRole("button", { name: "Submit quiz" }));
    expect(await screen.findByText(/Last score 50%. Try again after/)).toBeVisible();
    expect(screen.getByRole("button", { name: "Submit quiz" })).toBeDisabled();
    expect(completed).not.toHaveBeenCalled();
  });
  it("announces standalone course completion only after the server confirms all six saved passes", async () => {
    let confirmReadback!: (course: SalesCourse) => void;
    const readback = new Promise<SalesCourse>(resolve => { confirmReadback = resolve; });
    const finished = vi.fn();
    window.addEventListener("galaxy-training-finished", finished);
    try {
      vi.mocked(readSalesCourse).mockResolvedValueOnce(all(5)).mockReturnValue(readback);
      vi.mocked(submitSalesQuiz).mockResolvedValue(passed);
      open();
      fireEvent.click(await screen.findByLabelText("Confirm"));
      fireEvent.click(screen.getByRole("button", { name: "Submit quiz" }));
      await waitFor(() => expect(readSalesCourse).toHaveBeenCalledTimes(2));
      expect(finished).not.toHaveBeenCalled();
      confirmReadback(all(6));
      await waitFor(() => expect(finished).toHaveBeenCalledTimes(1));
      expect((finished.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ userId: "staff-with-no-agent-row" });
      expect(JSON.parse(localStorage.getItem("galaxy-training-finished")!)).toMatchObject({ userId: "staff-with-no-agent-row" });
    } finally {
      window.removeEventListener("galaxy-training-finished", finished);
    }
  });
  it("shows a failed self progress read with a recoverable retry", async () => {
    vi.mocked(readSalesCourse).mockRejectedValue(new Error("Training history needs review."));
    open();
    expect(await screen.findByRole("alert")).toHaveTextContent("Training history needs review.");
    vi.mocked(readSalesCourse).mockResolvedValue(all(1));
    fireEvent.click(screen.getByRole("button", { name: "Retry loading lessons" }));
    expect(await screen.findByText("1 of 6 sales lessons passed.")).toBeVisible();
  });
});
