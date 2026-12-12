import { supabase } from "@/integrations/supabase/client";
import type { OnboardingModule } from "@/hooks/useOnboardingCourse";

export interface SalesProgress {
  position: number;
  watched: boolean;
  passed: boolean;
  score: number | null;
  attempts: number;
  retry_at: string | null;
  completion_agent_id?: string | null;
}
export type SalesLesson = Omit<OnboardingModule, "phase_key" | "is_active" | "duration_seconds"> & {
  duration_seconds: number;
  questions: Array<{ id: string; question: string; options: string[]; order_index: number }>;
  progress: SalesProgress;
};
export interface SalesCourse { modules: SalesLesson[]; passed_count: number; complete: boolean }

const rpc = supabase.rpc.bind(supabase) as unknown as (
  name: string, args?: Record<string, unknown>
) => PromiseLike<{ data: unknown; error: { message: string } | null }>;

function validProgress(value: unknown): value is SalesProgress {
  const p = value as Partial<SalesProgress> | null;
  return !!p && Number.isInteger(p.position) && (p.position ?? -1) >= 0 &&
    typeof p.watched === "boolean" && typeof p.passed === "boolean" && Number.isInteger(p.attempts) &&
    (p.score === null || typeof p.score === "number") && (p.retry_at === null || typeof p.retry_at === "string");
}

export async function readSalesCourse(): Promise<SalesCourse> {
  const { data, error } = await rpc("galaxy_free_sales_course");
  if (error) throw new Error(error.message);
  const course = data as SalesCourse | null;
  if (!course || !Array.isArray(course.modules) || course.modules.length !== 6 ||
      typeof course.complete !== "boolean" || !Number.isInteger(course.passed_count) ||
      !course.modules.every(m => m && typeof m.id === "string" && typeof m.title === "string" &&
        m.duration_seconds > 0 && Array.isArray(m.video_parts) && m.video_parts.every(part => typeof part.url === "string" && part.duration_seconds > 0) &&
        Array.isArray(m.transcript_segments) && Array.isArray(m.questions) &&
        m.questions.every(q => typeof q.id === "string" && typeof q.question === "string" && Array.isArray(q.options) && q.options.length > 1) && validProgress(m.progress)) ||
      new Set(course.modules.map(m => m.id)).size !== 6) throw new Error("Galaxy couldn’t verify the six sales lessons.");
  return course;
}
async function readProgress(name: string, args: Record<string, unknown>) {
  const { data, error } = await rpc(name, args);
  if (error) throw new Error(error.message);
  if (!validProgress(data)) throw new Error("Galaxy couldn’t confirm this save. Retry to check your progress.");
  return data;
}
export const checkpointSalesLesson = (id: string, position: number) =>
  readProgress("galaxy_sales_lesson_checkpoint", { p_module_id: id, p_position: position });
export async function submitSalesQuiz(id: string, answers: Record<string, number>, attemptId: string) {
  const result = await readProgress("galaxy_submit_sales_quiz", { p_module_id: id, p_answers: answers, p_attempt_id: attemptId });
  if (result.passed && result.completion_agent_id) {
    // Graduation is already saved. The agent's existing completion workflow uses its own receipt.
    void supabase.functions.invoke("notify-course-complete", {
      body: { agentId: result.completion_agent_id, attemptId },
    }).then(({ error }) => { if (error) console.warn("The course completion workflow could not be confirmed."); },
      () => console.warn("The course completion workflow could not be reached."));
  }
  return result;
}
