import { Link } from "react-router-dom";
import { useAgentMomentum } from "@/hooks/useAgentMomentum";
import { QueryState, describeQuery } from "@/components/ui/query-state";

interface CourseReceipt {
  course_id: string;
  item_id: string;
  kind: string;
  passed: boolean | null;
}

const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export function PersonalTrainingBreakdown({ progress }: { progress?: CourseReceipt[] }) {
  const query = useAgentMomentum();
  const own = query.data;
  const lessons = progress?.filter(row => row.kind === "lesson").length;
  const passed = progress?.filter(row => row.kind === "quiz" && row.passed).length;
  const metrics = own?.has_agent ? [
    { label: "Posted deals today", value: `${own.deals_today} / ${own.personal_deal_goal}` },
    { label: "Licensed hires today", value: own.licensed_hires_today != null && own.licensed_hire_goal != null ? `${own.licensed_hires_today} / ${own.licensed_hire_goal}` : "—" },
    { label: "Posted premium today", value: currency.format(own.ap_today) },
    { label: "Posted deals · last 7 days", value: own.deals_7d ?? "—" },
    { label: "Reviewed calls today", value: `${own.reviews_today} / ${own.review_goal}` },
    { label: "Call review points this week", value: own.review_points_week },
  ] : [];
  return (
    <section aria-labelledby="personal-training-title" className="space-y-4 rounded-xl border border-border border-t-2 border-t-primary bg-card p-4 sm:p-5">
      <div>
        <h2 id="personal-training-title" className="text-xl font-bold">My training progress</h2>
        <p className="mt-1 text-sm text-muted-foreground">Your course completions, call reviews, production and recruiting. Daily results use Phoenix time.</p>
      </div>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-border p-3"><dt className="text-sm text-muted-foreground">Saved lessons</dt><dd className="text-xl font-bold">{lessons ?? "—"}</dd></div>
        <div className="rounded-lg border border-border p-3"><dt className="text-sm text-muted-foreground">Passed quizzes</dt><dd className="text-xl font-bold">{passed ?? "—"}</dd></div>
      </dl>
      <QueryState {...describeQuery(query)} label="your production and training activity" onRetry={() => void query.refetch()}>
        {metrics.length ? <dl className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {metrics.map(({ label, value }) => <div key={label} className="rounded-lg border border-border p-3">
            <dt className="text-sm text-muted-foreground">{label}</dt><dd className="text-xl font-bold tabular-nums">{value}</dd>
          </div>)}
        </dl> : <p className="text-sm text-muted-foreground">Production and recruiting progress opens when your agent account is linked.</p>}
      </QueryState>
      <Link to="/dashboard/training/library?tab=audit" className="inline-flex min-h-11 items-center text-sm font-semibold text-primary hover:underline">Review my calls</Link>
    </section>
  );
}
