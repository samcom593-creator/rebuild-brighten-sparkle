import { useMyNextStep } from "./useNextStepData";
import { Card } from "@/components/ui/card";
import { ArrowRight, Compass } from "lucide-react";
import { applicantNextStep } from "@/lib/applicantNextStep";

/**
 * The applicant's "Your next step" card on the public status page. Staff timing
 * (days in stage, overdue flags) stays off it: the applicant can't act on that.
 * Renders nothing while loading or when there is no next step; the page holds
 * its own loading state so nothing below gets pushed down.
 */
export function NextStepCandidateCard({ applicationId }: { applicationId: string }) {
  const { data } = useMyNextStep(applicationId);
  const step = applicantNextStep(data);
  if (!step) return null;

  return (
    <Card className="border border-emerald-500/30 p-5 sm:p-6">
      <div className="flex items-start gap-3">
        <div className="shrink-0 rounded-md border border-emerald-500/30 bg-card/60 p-3">
          <Compass className="h-6 w-6 text-emerald-300" aria-hidden="true" />
        </div>
        <div className="min-w-0">
          <p className="text-[11px] uppercase tracking-[0.18em] text-muted-foreground">Your next step</p>
          <h2 className="mt-0.5 text-xl font-bold tracking-tight sm:text-2xl">{step.title}</h2>
          {step.label && <p className="mt-1 text-sm leading-snug text-muted-foreground">{step.label}</p>}
        </div>
      </div>
      {step.message && <p className="mt-4 text-sm leading-relaxed text-foreground/90">{step.message}</p>}
      {step.url && (
        <a
          href={step.url}
          className="mt-4 inline-flex min-h-11 items-center gap-1.5 rounded-md border border-emerald-500/30 bg-card px-4 text-sm font-medium text-emerald-300 transition-colors hover:bg-muted"
        >
          Take the next step
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </a>
      )}
    </Card>
  );
}
