/**
 * EthosContractCheck (Sam, 2026-12-08): the contracting flag on every agent who sells.
 *
 * Sam: "make sure there's a contracting [check] to every agent who sells a policy. Should be checked on the
 * ethos spreadsheet ... either in the form of submitted or needs reparenting. Had an agent that almost lost a
 * massive agency owner."
 *
 * Contract:
 *   - source: owner_ethos_contract_check() (definer, admin only); sellers with a deal in the last 90 days.
 *   - the sheet is read every 30 min on the studio Mac (~/business-ops/ethos-contract-check/sync.py);
 *     pg_cron re-checks new deals every 15 min and emails Sam when an active seller is on neither tab.
 *   - wording and parsing: src/lib/ethosContractCheck.ts.
 * Read only. A failed read is an error line, never a zero.
 */
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/queryState";
import {
  STATE_LABEL,
  agentDetail,
  countByState,
  isFlagged,
  parseEthosContractCheck,
  sheetLine,
  type ContractState,
} from "@/lib/ethosContractCheck";

type RpcFn<T> = (fn: string, args?: Record<string, unknown>) => Promise<{ data: T | null; error: { message: string } | null }>;

const TONE: Record<ContractState, string> = {
  missing: "border-rose-400/40 bg-rose-400/10 text-rose-300",
  not_sent: "border-rose-400/40 bg-rose-400/10 text-rose-300",
  needs_reparenting: "border-amber-400/40 bg-amber-400/10 text-amber-300",
  in_ethos: "border-sky-400/40 bg-sky-400/10 text-sky-300",
  submitted: "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
};

export function EthosContractCheck() {
  const [showCovered, setShowCovered] = useState(false);
  const query = useQuery({
    queryKey: ["owner-ethos-contract-check"],
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as unknown as RpcFn<unknown>)("owner_ethos_contract_check");
      if (error) throw new Error(error.message);
      return parseEthosContractCheck(data);
    },
    staleTime: 120_000,
  });

  if (query.isLoading) return <Skeleton className="h-40 w-full" />;
  if (query.isError || !query.data) {
    return (
      <p role="alert" className="text-sm text-rose-300">
        The Ethos contract check could not load: {errorMessage(query.error, "unknown error")}
      </p>
    );
  }

  const { agents, sheet } = query.data;
  const counts = countByState(agents);
  const flagged = agents.filter(isFlagged);
  const others = agents.filter((a) => !isFlagged(a));
  const watch = (a: (typeof agents)[number]) => a.state === "needs_reparenting" || Boolean(a.waiver);
  const shown = showCovered ? [...flagged, ...others] : [...flagged, ...others.filter(watch)];
  const line = sheetLine(sheet);

  return (
    <section aria-label="Ethos contracts" className="space-y-4">
      <div>
        <p className="text-[15px] leading-6 text-foreground">
          {flagged.length === 0
            ? `All ${agents.length} agents who sold in the last 90 days have their Ethos contract on the sheet.`
            : `${flagged.length} of ${agents.length} agents who sold in the last 90 days have no Ethos contract on the sheet.`}
        </p>
        <p className={cn("mt-1 text-[13px] leading-5 text-muted-foreground", line.stale && "font-semibold text-amber-300")}>{line.text}</p>
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: "No contract on the sheet", value: counts.missing + counts.not_sent },
          { label: "Waived for now", value: counts.waived },
          { label: "Needs reparenting", value: counts.needs_reparenting },
          { label: "Submitted to Ethos", value: counts.submitted },
          { label: "In Ethos, not on the sheet", value: counts.in_ethos },
        ].map((item) => (
          <div key={item.label} className="rounded-xl border border-border bg-background/40 p-3">
            <dt className="text-[13px] leading-5 text-muted-foreground">{item.label}</dt>
            <dd className="text-xl font-semibold tabular-nums text-foreground">{item.value}</dd>
          </div>
        ))}
      </dl>

      {shown.length > 0 && (
        <ul aria-label="Sellers by Ethos contract" className="space-y-2">
          {shown.map((agent) => (
            <li key={agent.agentId} className="rounded-xl border border-border bg-background/40 p-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[15px] font-semibold text-foreground">{agent.name}</span>
                <span className={cn("rounded-full border px-2 py-0.5 text-[13px] font-semibold", TONE[agent.state])}>
                  {STATE_LABEL[agent.state]}
                </span>
                {agent.waiver && (
                  <span className="rounded-full border border-sky-400/40 bg-sky-400/10 px-2 py-0.5 text-[13px] font-semibold text-sky-300">
                    Waived for now
                  </span>
                )}
              </div>
              <p className="text-[13px] leading-5 text-muted-foreground">{agentDetail(agent)}</p>
              {agent.waiver && <p className="text-[13px] leading-5 text-sky-300">{agent.waiver}</p>}
              {agent.matchedBy === "name" && (
                <p className="text-[13px] leading-5 text-amber-300">Matched on name only: check the NPN on the sheet.</p>
              )}
            </li>
          ))}
        </ul>
      )}
      {others.some((a) => !watch(a)) && (
        <Button size="sm" variant="outline" onClick={() => setShowCovered((v) => !v)}>
          {showCovered ? "Hide submitted agents" : `Show all ${agents.length} sellers`}
        </Button>
      )}
    </section>
  );
}
