import { Link } from "react-router-dom";
import { ArrowUpRight, ShieldCheck } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { levelText } from "@/lib/contractReview";
import { useContractReview } from "@/hooks/useContractReview";
import { useAgentProfileDrawer } from "@/stores/agentProfileDrawer";
import { CarrierContractsPanel } from "@/components/team/CarrierContractsPanel";

/**
 * Saved profile details plus the existing team receipt tracker. Old portal circles are historical; their count
 * is never presented here as current readiness. This summary remains read-only.
 */
export function ContractingStanding({ agentId }: { agentId: string | null | undefined }) {
  const review = useContractReview(!!agentId);
  if (!agentId || !review.canRead) return null;
  const agent = review.roster?.agents.find((a) => a.agent_id === agentId);
  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-1">
          <div>
            <h3 className="flex items-center gap-1.5 text-sm font-semibold text-foreground"><ShieldCheck className="h-4 w-4 text-primary" aria-hidden /> Contracting</h3>
            <p className="text-sm text-muted-foreground">Saved placement and carrier receipts.</p>
          </div>
          <Link to={`/dashboard/team?view=contracting&review=${agentId}`} onClick={() => useAgentProfileDrawer.getState().close()} className="inline-flex min-h-11 items-center gap-1 text-sm font-semibold text-primary underline-offset-2 hover:underline">
            Open contracts <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </Link>
        </div>
        {review.query.isLoading ? <Skeleton className="h-16 w-full" /> : review.query.isError || !review.roster ? (
          <p role="alert" className="text-sm text-amber-700 dark:text-amber-400">
            The contracting review did not load. <button type="button" className="font-semibold underline" onClick={() => void review.query.refetch()}>Retry</button>
          </p>
        ) : !agent ? (
          <p className="text-sm text-muted-foreground">This agent has no active contracting record.</p>
        ) : (
          <>
            <dl className="grid gap-2 text-sm min-[380px]:grid-cols-2">
              <div><dt className="text-muted-foreground">Contracting profile</dt><dd className="font-semibold">{agent.profile.complete ? "Details saved" : "Details incomplete"}</dd></div>
              <div><dt className="text-muted-foreground">Recorded placement level</dt><dd className="font-semibold tabular-nums">{levelText(agent.level)}</dd></div>
            </dl>
            <CarrierContractsPanel key={agentId} agentId={agentId} readOnly />
          </>
        )}
      </CardContent>
    </Card>
  );
}
