/**
 * RecoveryCasesDueCard, on a producer's Home (2026-12-02).
 *
 * The recovery queue opened cases for producers and nothing told them. This says how many
 * of the signed-in person's own cases are due and links to the queue.
 *
 * Contract:
 *   - source: client_service_due_count(), the caller's own count and nothing else.
 *   - one or more due: the count and a link to /dashboard/client-service.
 *   - zero due: nothing renders, never an empty shell.
 *   - still loading, a failed read or an unknown count: nothing renders. This card never
 *     says "0 due" about a number it could not read. The failure is still recorded by the
 *     shared query error log, and the queue page reports its own load errors.
 */
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ClipboardCheck } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { useAuth } from "@/hooks/useAuth";
import { RECOVERY_DUE_COUNT_KEY, RECOVERY_QUEUE_PATH, fetchRecoveryDueCount } from "@/lib/recoveryDueCount";

export function RecoveryCasesDueCard() {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: [...RECOVERY_DUE_COUNT_KEY, user?.id],
    queryFn: fetchRecoveryDueCount,
    enabled: Boolean(user?.id),
    staleTime: 30_000,
    retry: false,
  });

  const due = query.isSuccess ? query.data : null;
  if (due === null || due < 1) return null;

  return (
    <GlassCard className="flex flex-wrap items-center justify-between gap-3 border-primary/40 bg-primary/5 p-4" data-testid="recovery-cases-due">
      <div className="flex min-w-0 items-center gap-3">
        <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary" aria-hidden="true">
          <ClipboardCheck className="h-5 w-5" />
        </span>
        <div className="min-w-0">
          <p className="text-base font-semibold leading-tight">
            {due.toLocaleString()} recovery {due === 1 ? "case" : "cases"} due
          </p>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Deals that need a carrier check or a client follow-up. Record what you find on each one.
          </p>
        </div>
      </div>
      <Button asChild className="h-11 sm:h-10">
        <Link to={RECOVERY_QUEUE_PATH}>Open my recovery queue <ArrowRight className="ml-1.5 h-4 w-4" aria-hidden="true" /></Link>
      </Button>
    </GlassCard>
  );
}

export default RecoveryCasesDueCard;
