/**
 * CarrierCoverage (Sam, 2026-12-08): the owner's list of posted deals the carriers do not list.
 *
 * Sam: "Jontay's policy tab still shows no carrier policies on file. Make a system to track that."
 *
 * Contract:
 *   - source: owner_carrier_coverage() (definer, admin only), last 60 days of site deals.
 *   - wording and parsing: src/lib/carrierCoverage.ts.
 *   - history: carrier_coverage_daily, one row a day from pg_cron.
 * Read only. A failed read is an error line, never a zero.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/queryState";
import { usd } from "@/lib/moneyBoard";
import {
  REASON_LABEL,
  agentLine,
  dealReasonLine,
  dealsForAgent,
  parseCarrierCoverage,
  sourceLine,
  trendLine,
} from "@/lib/carrierCoverage";

type RpcFn<T> = (fn: string, args?: Record<string, unknown>) => Promise<{ data: T | null; error: { message: string } | null }>;

const QUERY_KEY = ["owner-carrier-coverage"] as const;
const WINDOW_DAYS = 60;
const FIRST_SHOWN = 8;

function shortDay(value: string | null): string {
  if (!value) return "never";
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function CarrierCoverage() {
  const [open, setOpen] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const query = useQuery({
    queryKey: QUERY_KEY,
    queryFn: async () => {
      const { data, error } = await (supabase.rpc as unknown as RpcFn<unknown>)("owner_carrier_coverage", { p_days: WINDOW_DAYS });
      if (error) throw new Error(error.message);
      return parseCarrierCoverage(data);
    },
    staleTime: 120_000,
  });
  const data = query.data;
  const trend = useMemo(() => (data ? trendLine(data.trend) : null), [data]);

  if (query.isLoading) return <Skeleton className="h-40 w-full" />;
  if (query.isError || !data) {
    return (
      <p role="alert" className="text-sm text-rose-300">
        The carrier records list could not load: {errorMessage(query.error, "unknown error")}
      </p>
    );
  }

  const { totals } = data;
  const checked = totals.posted - totals.noFeed;
  const agents = showAll ? data.agents : data.agents.slice(0, FIRST_SHOWN);
  return (
    <section aria-label="Carrier records" className="space-y-4">
      <div>
        <p className="text-[15px] leading-6 text-foreground">
          {totals.missing === 0
            ? `All ${checked} Ethos and Combined deals posted in the last ${data.windowDays} days are in the carrier's records.`
            : `${totals.missing} of ${checked} Ethos and Combined deals posted in the last ${data.windowDays} days are not in the carrier's records: ${usd(totals.missingAp)} a year.`}
        </p>
        <p className="mt-1 text-[13px] leading-5 text-muted-foreground">
          {data.sources.map((source, index) => {
            const line = sourceLine(source);
            return (
              <span key={source.carrier}>
                {index > 0 && " · "}
                <span className={cn(line.stale && "font-semibold text-amber-300")}>{line.text}</span>
              </span>
            );
          })}
          {" · "}
          <span className="font-semibold text-amber-300">Ayro last read {shortDay(data.ayroLastRead)}</span>
        </p>
        {trend && <p className="mt-1 text-[13px] leading-5 text-muted-foreground">{trend}</p>}
      </div>

      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Not in carrier records", value: totals.missing },
          { label: "Filed under another agent's code", value: totals.otherCode },
          { label: "On file under own code", value: totals.onFile },
          { label: "No carrier feed", value: totals.noFeed },
        ].map((item) => (
          <div key={item.label} className="rounded-xl border border-border bg-background/40 p-3">
            <dt className="text-[13px] leading-5 text-muted-foreground">{item.label}</dt>
            <dd className="text-xl font-semibold tabular-nums text-foreground">{item.value}</dd>
          </div>
        ))}
      </dl>

      {data.agents.length > 0 && (
        <div>
          <h3 className="text-base font-semibold text-foreground">By agent</h3>
          <ul className="mt-2 space-y-2">
            {agents.map((agent) => {
              const deals = dealsForAgent(data.deals, agent.agentId);
              const expanded = open === agent.agentId;
              return (
                <li key={agent.agentId} className="rounded-xl border border-border bg-background/40 p-3">
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-[15px] font-semibold text-foreground">{agent.name}</span>
                        {agent.tabEmpty && (
                          <span className="rounded-full border border-amber-400/40 bg-amber-400/10 px-2 py-0.5 text-[13px] font-semibold text-amber-300">
                            Policy tab empty
                          </span>
                        )}
                      </div>
                      <p className="text-[13px] leading-5 text-muted-foreground">{agentLine(agent, usd)}</p>
                      {agent.topReason && (
                        <p className="text-[13px] leading-5 text-foreground">Most common: {REASON_LABEL[agent.topReason]}</p>
                      )}
                    </div>
                    {deals.length > 0 && (
                      <Button
                        size="sm"
                        variant="outline"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? "Hide" : "Show"} deals not found for ${agent.name}`}
                        onClick={() => setOpen(expanded ? null : agent.agentId)}
                      >
                        {expanded ? "Hide deals" : `Show ${deals.length} deal${deals.length === 1 ? "" : "s"}`}
                      </Button>
                    )}
                  </div>
                  {expanded && (
                    <ul aria-label={`Deals not found for ${agent.name}`} className="mt-3 space-y-2 border-t border-border pt-3">
                      {deals.map((deal) => (
                        <li key={deal.dealId} className="text-[13px] leading-5">
                          <p className="font-semibold text-foreground">
                            {deal.client ?? "Client not entered"} · {deal.carrier ?? "Carrier not entered"} · {deal.policyNumber ?? "no policy number"}
                            {deal.annualPremium !== null && <span className="tabular-nums"> · {usd(deal.annualPremium)}</span>}
                          </p>
                          <p className="text-muted-foreground">Posted {shortDay(deal.postedOn)}. {dealReasonLine(deal)}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          {data.agents.length > FIRST_SHOWN && (
            <Button className="mt-2" size="sm" variant="outline" onClick={() => setShowAll((value) => !value)}>
              {showAll ? "Show fewer" : `Show all ${data.agents.length} agents`}
            </Button>
          )}
        </div>
      )}

      {data.countedTwice.count > 0 && (
        <details className="rounded-xl border border-border bg-background/40 p-3">
          <summary className="cursor-pointer text-[15px] font-semibold text-foreground">
            {data.countedTwice.count} deal{data.countedTwice.count === 1 ? "" : "s"} counted twice in production: {usd(data.countedTwice.annualPremium)} extra premium
          </summary>
          <p className="mt-2 text-[13px] leading-5 text-muted-foreground">
            The same policy number is on a site post and on an outside book row, and both count.
          </p>
          <ul className="mt-2 space-y-1">
            {data.countedTwice.rows.map((row, index) => (
              <li key={`${row.policyNumber ?? "none"}-${index}`} className="text-[13px] leading-5 text-foreground">
                {row.agent} · {row.policyNumber ?? "no policy number"} · {shortDay(row.postedOn)}
                {row.extraAp !== null && <span className="tabular-nums"> · {usd(row.extraAp)} extra</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
