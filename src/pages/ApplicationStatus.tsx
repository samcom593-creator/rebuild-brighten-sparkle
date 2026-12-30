import { useParams } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { usePageTitle } from "@/hooks/usePageTitle";
import { ApplicationConfirmationV2 as ApplicationConfirmation } from "@/components/landing/ApplicationConfirmationV2";
import { NextStepCandidateCard } from "@/components/next-step/NextStepCandidateCard";
import { useMyNextStep } from "@/components/next-step/useNextStepData";
import { ApplicantSelfReport } from "@/components/landing/ApplicantSelfReport";
import { ApplicantAskBot } from "@/components/landing/ApplicantAskBot";
import { useApplicationStatus } from "@/hooks/useApplicationStatus";

// Public status page — applicants can come back at any time via
// /status/<applicationId> and see exactly where their application is, who
// owns it, and what the next move is. The RPC is SECURITY DEFINER + only
// returns by id, so no auth required.
export default function ApplicationStatus() {
  usePageTitle("Your Galaxy Application Status");
  const { applicationId } = useParams<{ applicationId: string }>();
  const queryClient = useQueryClient();
  // react-query result: the snapshot is on .data.
  const { data: snap, isLoading: statusLoading } = useApplicationStatus(applicationId ?? null);
  const { data: nextStep, isLoading: stepLoading } = useMyNextStep(applicationId);

  // Both answers decide which cards show. Drawing the page before they land
  // pushed the question box and everything under it down as each card arrived.
  if (statusLoading || stepLoading) {
    return (
      <div className="min-h-screen bg-background" role="status" aria-label="Loading your application status">
        <div className="container mx-auto max-w-3xl space-y-4 px-4 pt-6">
          <Skeleton className="h-40 rounded-md" />
          <Skeleton className="h-64 rounded-md" />
          <Skeleton className="h-48 rounded-md" />
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-background">
      {applicationId && (
        <div className="container mx-auto px-4 pt-6 max-w-3xl space-y-4">
          {/* Always show "what's next" first — no scrolling required. */}
          <NextStepCandidateCard applicationId={applicationId} />
          {/* XCEL Gmail pull fallback — applicants can self-report progress.
              Held back until the snapshot loads so a licensed applicant is
              never shown the licensing self-report buttons. */}
          {snap && (
            <ApplicantSelfReport
              applicationId={applicationId}
              currentStage={nextStep?.stage_key ?? null}
              licenseStatus={snap.license_status}
              onReported={async () => {
                await Promise.all([
                  queryClient.invalidateQueries({ queryKey: ["application-status", applicationId] }),
                  queryClient.invalidateQueries({ queryKey: ["my_next_step", applicationId] }),
                ]);
              }}
            />
          )}
          {/* Numbers + the ask-a-question assistant; every ladder email links here (#ask). */}
          <ApplicantAskBot applicationId={applicationId} />
        </div>
      )}
      <ApplicationConfirmation
        applicationId={applicationId ?? null}
        showCalendly={false}
      />
    </div>
  );
}
