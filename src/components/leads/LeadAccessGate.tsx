import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { useLeadAccess } from "@/hooks/useLeadAccess";
import { helpRequestHref } from "@/lib/helpRequest";

/**
 * Keep lead inventory and client detail requests unmounted until cleared.
 * Two things close Leads: not being cleared onto the team, and an owner pause.
 * Training and licence paperwork never do (Sam, 2026-12-09): an agent whose
 * leads had just been pulled was told to finish the sales course instead.
 */
export function LeadAccessGate({ children }: { children: ReactNode }) {
  const access = useLeadAccess();
  const status = access.data;
  if (!access.isError && status?.allowed === true) return <>{children}</>;
  const paused = !access.isError && status?.paused_by_owner === true;

  return <main className="mx-auto w-full max-w-3xl space-y-5 px-4 py-6 sm:px-6">
    <header className="space-y-2">
      <h1 className="text-3xl font-bold">{paused ? "Your leads are paused" : "Leads"}</h1>
      <p className="text-muted-foreground">{paused
        ? "Get on camera in the Discord room and message Sam with the button below. Your leads are saved and come back as soon as you are resumed."
        : "Home and the rest of your workspace stay available."}</p>
    </header>
    {access.isPending ? <p role="status">Checking your access…</p>
      : access.isError || !status ? <p role="alert">Galaxy couldn’t verify your lead access. Retry the check.</p>
      : paused ? null
      : <p role="alert">Your account is not cleared for Leads yet. Tap Ask for Leads access and the office gets your request.</p>}
    <div className="flex flex-wrap gap-2">
      {/* MP-316: never "ask your manager" with nothing to tap. Both open a tracked Support Desk request. */}
      {!access.isPending && !access.isError && status && (paused
        ? <Button asChild className="min-h-11"><Link to={helpRequestHref("leads-paused")}>Message Sam</Link></Button>
        : <Button asChild className="min-h-11"><Link to={helpRequestHref("leads-access")}>Ask for Leads access</Link></Button>)}
      <Button type="button" variant="outline" className="min-h-11" onClick={() => void access.refetch()} disabled={access.isFetching}>Retry access check</Button>
      <Button asChild variant="outline" className="min-h-11"><Link to="/dashboard">Back Home</Link></Button>
    </div>
  </main>;
}
