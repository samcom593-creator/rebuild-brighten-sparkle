import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useLeadAccess } from "@/hooks/useLeadAccess";
import { TRAINING_ROUTES } from "@/lib/trainingRoutes";

/**
 * Coaching lives on Home. Nothing here, and nothing on Leads, holds leads back for training.
 * Sam 2026-12-18: an agent's Home never judges them. This card only appears to help a new
 * agent toward their first sale; it is never triggered by a pace or shortfall read.
 */
export function SalesTrainingGuidance({ agentId }: { agentId: string }) {
  const access = useLeadAccess();
  if (!agentId || access.isPending || access.isError || !access.data?.workspace_eligible) return null;
  if (access.data.has_recorded_sale !== false) return null;

  const resume = !access.data.course_complete;
  const passed = access.data.course_passed_count ?? 0;
  return <section aria-label="Sales training guidance" className="space-y-3 rounded-xl border border-primary/35 bg-card p-4 sm:p-5">
    <div className="space-y-2">
      <p className="text-sm font-semibold text-primary">Your next training step</p>
      <h2 className="text-xl font-semibold">Build toward your first sale</h2>
      <p className="text-sm text-muted-foreground">{resume
        ? "Finish your saved sales lessons, practice the script with your manager, and get ready for your first client conversations."
        : "Your sales course is complete. Run the script with your manager and bring it to your next client conversations."}</p>
      {resume && passed > 0 && <p className="text-sm">{passed} of 6 sales lessons passed. Your progress is saved.</p>}
    </div>
    <div className="flex flex-wrap gap-2">
      <Button asChild className="min-h-11"><Link to={TRAINING_ROUTES.fieldCourse}>{resume ? "Continue sales training" : "Review sales training"}</Link></Button>
      <Button asChild variant="outline" className="min-h-11"><Link to="/dashboard/onboarding">Onboarding guide</Link></Button>
    </div>
  </section>;
}
