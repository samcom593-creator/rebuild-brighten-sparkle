import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight, PhoneCall, RefreshCw } from "lucide-react";

import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { Input } from "@/components/ui/input";
import { PageRange } from "@/components/ui/page-range";
import { useListSearch } from "@/hooks/useListSearch";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { Skeleton } from "@/components/ui/skeleton";
import { TonePill } from "@/components/ui/delight/ToneBubble";
import { cn } from "@/lib/utils";
import { errorMessage } from "@/lib/queryState";
import {
  SLA_STATES,
  SLA_STATE_META,
  licenseLabel,
  personHref,
  waitingFor,
  type SlaQueueRow,
  type SlaState,
} from "@/lib/recruitSlaQueue";

/**
 * Recruit SLA queue (WP3, 2026-11-10). The first thing on /dashboard/recruiting and
 * "My queue" on /va-team: every open recruit who needs a human, licensed first, then
 * whoever has waited longest. Each row opens the person in the worklist below, where
 * the call outcome is recorded (record_recruiting_outcome), which is what clears it.
 *
 * Reads through recruit_sla_queue_page. The staff-only, security-invoker view
 * still defines who is waiting and who can see them.
 */
const PAGE_SIZE = 8;
interface QueuePage {
  rows: SlaQueueRow[];
  total: number;
  offset: number;
  waiting: number;
  counts: Partial<Record<SlaState, number>>;
}

export function RecruitSlaQueue({
  mineOnly = false,
  title,
  className,
}: {
  /** Pin the queue to the signed-in user's recruits (VA portal "My queue"). */
  mineOnly?: boolean;
  title?: string;
  className?: string;
}) {
  const { user } = useAuth();
  const [mineToggle, setMineToggle] = useState(false);
  const [filter, setFilter] = useState<SlaState | "ALL">("ALL");
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const searchTerm = useListSearch(search);
  const mine = mineOnly || mineToggle;

  const { data, error, isLoading, isFetching, isPlaceholderData, refetch } = useQuery({
    queryKey: ["recruit-sla-queue", user?.id, mine, filter, searchTerm, page],
    enabled: Boolean(user?.id) && searchTerm === search.trim(),
    staleTime: 30_000,
    placeholderData: (previous, query) => query?.queryKey[1] === user?.id && query?.queryKey[2] === mine ? previous : undefined,
    queryFn: async (): Promise<QueuePage> => {
      const { data, error } = await supabase.rpc("recruit_sla_queue_page" as never, {
        p_mine: mine, p_state: filter, p_search: searchTerm, p_page: page,
      } as never);
      if (error) throw error;
      if (!Array.isArray((data as unknown as QueuePage | null)?.rows)) throw new Error("The recruit queue returned no page.");
      return data as unknown as QueuePage;
    },
  });
  const loading = !user?.id || isLoading || isPlaceholderData || searchTerm !== search.trim();
  const counts = error ? undefined : data?.counts;
  const now = Date.now();

  return (
    <GlassCard className={cn("space-y-4 p-4 sm:p-5", className)} aria-labelledby="recruit-sla-queue-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="recruit-sla-queue-title" className="flex items-center gap-2 text-lg font-semibold">
            <PhoneCall className="h-5 w-5 shrink-0" aria-hidden="true" />
            {title ?? "Needs a human today"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {error ? "Queue unavailable" : counts && data ? `${data.waiting.toLocaleString()} waiting. Licensed first, then longest wait.` : "Loading the queue…"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Call now (2026-12-09): the one-person calling screen, where a tap marks the call.
              Outlined, not solid: this queue also sits on pages that keep one solid button. */}
          <Button asChild size="sm" variant="outline" className="h-11 gap-1.5 border-primary/60 font-bold">
            <Link to="/dashboard/recruiting/call-now">
              <PhoneCall className="h-4 w-4 text-primary" aria-hidden="true" />
              Start calling
            </Link>
          </Button>
          {!mineOnly && (
            <Button
              variant={mineToggle ? "default" : "outline"}
              size="sm"
              className="h-11"
              aria-pressed={mineToggle}
              onClick={() => { setMineToggle((v) => !v); setPage(0); }}
            >
              Mine
            </Button>
          )}
          <Button variant="ghost" size="sm" className="h-11 gap-1.5" onClick={() => void refetch()} disabled={isFetching || loading}>
            <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} aria-hidden="true" />
            Refresh
          </Button>
        </div>
      </div>

      <Input aria-label="Search the recruit queue" placeholder="Search recruit, state or owner" value={search} className="h-11"
        onChange={(event) => { setSearch(event.target.value); setPage(0); }} />
      <div className="flex flex-wrap gap-2" role="group" aria-label="Filter by queue status">
        <button
          type="button"
          onClick={() => { setFilter("ALL"); setPage(0); }}
          aria-pressed={filter === "ALL"}
          className={cn("inline-flex h-11 items-center rounded-full border px-3 text-sm font-medium", filter === "ALL" ? "border-foreground" : "border-border text-muted-foreground")}
        >
          All {counts && data ? data.waiting : "…"}
        </button>
        {SLA_STATES.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => { setFilter(s); setPage(0); }}
            aria-pressed={filter === s}
            className={cn("inline-flex h-11 items-center rounded-full", filter === s ? "ring-2 ring-foreground/40" : "opacity-90")}
          >
            <TonePill tone={SLA_STATE_META[s].tone}>
              {SLA_STATE_META[s].label} {counts ? counts[s] ?? 0 : "…"}
            </TonePill>
          </button>
        ))}
      </div>

      {error ? (
        <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/40 p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span>Could not load the recruit queue: {errorMessage(error)}</span>
        </div>
      ) : loading ? (
        <div className="space-y-2">
          {[0, 1, 2].map((n) => (
            <Skeleton key={`sla-skeleton-${n}`} className="h-14 w-full" />
          ))}
        </div>
      ) : !data?.rows.length ? (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
          {data?.waiting ? "No recruits match these filters." : "Nobody is waiting on a human right now."}
        </p>
      ) : (
        <ul className="divide-y rounded-md border">
          {data.rows.map((row) => {
            const meta = SLA_STATE_META[row.sla_state] ?? SLA_STATE_META.FOLLOWUP_DUE;
            return (
              <li key={row.application_id} className="flex items-center gap-3 px-3 py-2.5">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                    <span className="truncate font-medium">{row.first_name?.trim() || "No name"}</span>
                    <span className="text-sm text-muted-foreground">
                      {licenseLabel(row.license_status)}
                      {row.state ? ` · ${row.state}` : ""}
                    </span>
                    <TonePill tone={meta.tone}>{meta.label}</TonePill>
                    {row.email_bounced_at && <TonePill tone="slate">Email bounced</TonePill>}
                  </div>
                  <p className="mt-0.5 text-sm text-muted-foreground">
                    {meta.action} · waiting {waitingFor(row.created_at, now)}
                    {row.owner_first_name ? ` · owner ${row.owner_first_name}` : ""}
                  </p>
                </div>
                <Link
                  to={personHref(row.application_id)}
                  aria-label={`Open ${row.first_name?.trim() || "this recruit"}`}
                  className="inline-flex h-11 shrink-0 items-center gap-1 rounded-md border px-3 text-sm font-medium hover:bg-muted/50 focus-visible:bg-muted/50"
                >
                  Open
                  <ChevronRight className="h-4 w-4" aria-hidden="true" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}

      {data && !loading && !error && (
        <PageRange offset={data.offset} shown={data.rows.length} total={data.total} label="matching recruits"
          onPrevious={() => setPage(data.offset / PAGE_SIZE - 1)} onNext={() => setPage(data.offset / PAGE_SIZE + 1)} />
      )}
    </GlassCard>
  );
}
