import { Link } from "react-router-dom";
import { useAgentMomentum } from "@/hooks/useAgentMomentum";
import { QueryState, describeQuery } from "@/components/ui/query-state";
import { TRAINING_ROUTES } from "@/lib/trainingRoutes";

interface CourseReceipt {
  course_id: string;
  item_id: string;
  kind: string;
  passed: boolean | null;
}

/**
 * My progress: training facts only (Sam, 2026-12-18). Production, premium and
 * recruiting counts live on Home; on a training page a new hire's first week
 * read as "$0" and "0 / 3". Every tile here is something the agent finished,
 * and a fact shows only once it is above zero.
 */
export function PersonalTrainingBreakdown({ progress }: { progress?: CourseReceipt[] }) {
  const query = useAgentMomentum();
  const own = query.data?.has_agent ? query.data : null;
  const lessons = progress?.filter((row) => row.kind === "lesson").length ?? 0;
  const passed = progress?.filter((row) => row.kind === "quiz" && row.passed).length ?? 0;
  const facts = [
    { label: "Lessons completed", value: lessons },
    { label: "Quizzes passed", value: passed },
    { label: "Calls reviewed today", value: own?.reviews_today ?? 0 },
    { label: "Call review points this week", value: own?.review_points_week ?? 0 },
  ].filter((fact) => fact.value > 0);
  const loading = progress === undefined || query.isLoading;

  return (
    <section aria-labelledby="personal-training-title" className="space-y-4 rounded-xl border border-border border-t-2 border-t-primary bg-card p-4 sm:p-5">
      <div>
        <h2 id="personal-training-title" className="text-xl font-bold">My training progress</h2>
        <p className="mt-1 text-sm text-muted-foreground">Lessons, quizzes and call reviews you have finished. Daily counts use Phoenix time.</p>
      </div>
      {loading ? (
        <QueryState status="loading" label="your training progress" />
      ) : facts.length > 0 ? (
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {facts.map(({ label, value }) => (
            <div key={label} className="rounded-lg border border-border p-3">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="text-xl font-bold tabular-nums">{value}</dd>
            </div>
          ))}
        </dl>
      ) : (
        <p className="text-sm text-muted-foreground">
          Your wins land here. Finish a lesson, pass a quiz or review a call and it shows up on this page.
        </p>
      )}
      {query.isError && (
        <QueryState {...describeQuery(query)} compact label="your call reviews" onRetry={() => void query.refetch()} />
      )}
      <div className="flex flex-wrap gap-x-5">
        <Link to={`${TRAINING_ROUTES.home}?tab=path`} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">Keep training</Link>
        <Link to={`${TRAINING_ROUTES.home}?tab=audit`} className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">Review my calls</Link>
      </div>
    </section>
  );
}
