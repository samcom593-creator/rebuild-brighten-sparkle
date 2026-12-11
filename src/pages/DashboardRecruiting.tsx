import { HireActivationPulse } from "@/components/recruiting/HireActivationPulse";
import { lazy } from "react";
import { useSearchParams } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { RecruitingWorkspaceNav } from "@/components/recruiting/RecruitingWorkspaceNav";
import { NoHireLeftBehindPanel } from "@/components/recruiting/NoHireLeftBehindPanel";
import { RecruitingWorklist } from "@/components/pipeline/worklist/RecruitingWorklist";
import { RecruitSlaQueue } from "@/components/pipeline/worklist/RecruitSlaQueue";

const ApplicantsClassicView = lazy(() => import("./DashboardApplicants"));

/**
 * /dashboard/recruiting — APEX OS §5: the recruiting worklist is the default view.
 * `?view=classic` keeps the previous applicants table (terminate/restore, scoring,
 * interviews, speed-to-lead) reachable while its capabilities move into the worklist.
 */
export default function DashboardRecruiting() {
  const [searchParams] = useSearchParams();
  const { isAdmin, isManager, isVaManager, isVa } = useAuth();
  if (searchParams.get("view") === "classic") return <ApplicantsClassicView />;
  return (
    <div className="page-enter w-full space-y-5 pb-24">
      <RecruitingWorkspaceNav />
      {(isAdmin || isManager) && <HireActivationPulse />}
      {/* WP3: the SLA queue is the first thing staff see; rows open the person below. */}
      {(isAdmin || isManager || isVaManager || isVa) && <RecruitSlaQueue />}
      <RecruitingWorklist />
      {(isAdmin || isManager || isVaManager || isVa) && <NoHireLeftBehindPanel />}
    </div>
  );
}
