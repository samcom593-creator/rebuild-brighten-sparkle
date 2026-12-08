import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useLeadAccess } from "@/hooks/useLeadAccess";
import { CONTRACTING_PROFILE_PATH } from "@/lib/contractingLinks";
import { TRAINING_ROUTES } from "@/lib/trainingRoutes";

/** Keep lead inventory and client detail requests unmounted until cleared. */
export function LeadAccessGate({ children }: { children: ReactNode }) {
  const access = useLeadAccess();
  const status = access.data;
  if (!access.isError && status?.allowed === true) return <>{children}</>;
  const paused = !access.isError && status?.paused_by_owner === true;

  return <main className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 sm:px-6">
    <header className="space-y-2">
      <h1 className="text-3xl font-bold">{paused ? "Your leads are paused" : "Before you open Leads"}</h1>
      <p className="text-muted-foreground">{paused
        ? "Get on camera in the Discord room and message Sam. Your leads are saved and come back as soon as you are resumed."
        : "Your license and saved sales training determine access to leads. Home and the rest of your workspace stay available."}</p>
    </header>
    {access.isPending ? <p role="status">Checking your license and training…</p>
      : access.isError || !status ? <p role="alert">Galaxy couldn’t verify your lead access. Retry the check.</p>
      : paused ? null
      : !status.workspace_eligible ? <p role="alert">Your account is not cleared for Leads. Ask your manager to review your workspace access.</p>
      : <ul className="space-y-3" aria-label="Lead access requirements">
        {status.license_required && <li className="space-y-3 rounded-xl border bg-card p-4">
          <h2 className="text-lg font-semibold">Verified life insurance license</h2>
          {status.license_verified ? <p>License verified.</p> : <>
            <p>Your active life insurance license still needs verification. Add your NPN and legal details, then ask your manager to verify your license.</p>
            <div className="flex flex-wrap gap-2">
              <Button asChild className="min-h-11"><Link to={CONTRACTING_PROFILE_PATH}>Update license details</Link></Button>
              <Button asChild variant="outline" className="min-h-11"><Link to="/get-licensed">Licensing guide</Link></Button>
            </div>
          </>}
        </li>}
        {status.course_required ? <li className="space-y-3 rounded-xl border bg-card p-4">
          <h2 className="text-lg font-semibold">Sales course</h2>
          <p>{status.course_passed_count} of 6 lessons passed. {status.course_complete ? "Your course is complete." : "Resume your saved lessons and pass the remaining quizzes before opening Leads."}</p>
          {!status.course_complete && <Button asChild className="min-h-11"><Link to={TRAINING_ROUTES.fieldCourse}>Continue sales course</Link></Button>}
        </li> : status.has_recorded_sale ? <li className="rounded-xl border bg-card p-4">Your prior sales satisfy the sales-training requirement.</li> : null}
      </ul>}
    <div className="flex flex-wrap gap-2">
      <Button type="button" variant="outline" className="min-h-11" onClick={() => void access.refetch()} disabled={access.isFetching}>Retry access check</Button>
      <Button asChild variant="outline" className="min-h-11"><Link to="/dashboard">Back Home</Link></Button>
    </div>
  </main>;
}
