import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useLeadAccess } from "@/hooks/useLeadAccess";
import { useProducerWorkspace, useRecordedProductionGoal } from "@/hooks/useProducerWorkspace";
import { producerPace } from "@/lib/producerWorkspace";
import { TRAINING_ROUTES } from "@/lib/trainingRoutes";

/** Coaching lives on Home. Nothing here, and nothing on Leads, holds leads back for training. */
export function SalesTrainingGuidance({ agentId, hideFirstSale = false }: { agentId: string; hideFirstSale?: boolean }) {
  const access = useLeadAccess();
  const plan = useProducerWorkspace(agentId, access.data?.has_recorded_sale === true);
  const workspace = !plan.isError && plan.data?.target_source === "assigned_personal_goal" ? plan.data : undefined;
  const goal = useRecordedProductionGoal(workspace);
  if (access.isPending || access.isError || !access.data?.workspace_eligible) return null;
  const firstSale = access.data.has_recorded_sale === false;
  const behind = Boolean(workspace && !goal.isError && goal.data &&
    producerPace({ ...workspace, target_ap: goal.data }).status === "Behind pace");
  if (!firstSale && !behind) return null;
  // The Keep card already carries a new hire's first-sale step. The behind-pace message stays for everyone.
  if (firstSale && hideFirstSale) return null;

  const resume = firstSale && !access.data.course_complete;
  return <section aria-label="Sales training guidance" className="space-y-3 rounded-xl border border-primary/35 bg-card p-4 sm:p-5">
    <div className="space-y-2">
      <p className="text-sm font-semibold text-primary">Your next training step</p>
      <h2 className="text-xl font-semibold">{firstSale ? "Build toward your first sale" : "Bring your production back on pace"}</h2>
      <p className="text-sm text-muted-foreground">{firstSale
        ? resume ? "No sale is recorded yet. Finish your saved sales lessons, practice the script with your manager, and prepare for your first client conversations."
          : access.data.course_complete ? "No sale is recorded yet. Your sales course is complete. Review the script with your manager and apply it to your next client conversations."
            : "No sale is recorded yet. Review the sales lessons with your manager and prepare for your first client conversations."
        : "Your posted production is behind your monthly target for the selling days elapsed. Review sales training with your manager and use it on your next calls."}</p>
      {resume && <p className="text-sm">{access.data.course_passed_count} of 6 sales lessons passed. Your progress is saved.</p>}
    </div>
    <div className="flex flex-wrap gap-2">
      <Button asChild className="min-h-11"><Link to={TRAINING_ROUTES.fieldCourse}>{resume ? "Continue sales training" : "Review sales training"}</Link></Button>
      <Button asChild variant="outline" className="min-h-11"><Link to={firstSale ? "/dashboard/onboarding" : "/dashboard/my-leads"}>{firstSale ? "Onboarding guide" : "Open My Leads"}</Link></Button>
    </div>
  </section>;
}
