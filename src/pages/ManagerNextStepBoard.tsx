import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams, Link } from "react-router-dom";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { AlertTriangle, Compass, Filter } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { cn } from "@/lib/utils";
import { QueryState } from "@/components/ui/query-state";

type PersonRef = {
  application_id: string | null;
  agent_id: string | null;
  first_name: string;
  last_name: string;
  days_in_stage: number;
  is_stalled: boolean;
  sla_due_at: string | null;
};

type BoardRow = {
  manager_user_id: string | null;
  stage_key: string;
  stage_display_name: string;
  order_index: number;
  color_hex: string;
  person_count: number;
  stalled_count: number;
  over_week_count: number;
  avg_days_in_stage: number | null;
  max_days_in_stage: number | null;
  persons: PersonRef[];
};

export default function ManagerNextStepBoard() {
  const { user, isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const overrideManager = params.get("manager");
  const managerId = isAdmin && overrideManager ? overrideManager : user?.id ?? null;
  const [stalledOnly, setStalledOnly] = useState(false);

  const { data: rows = [], isLoading, isError, error, refetch } = useQuery<BoardRow[]>({
    queryKey: ["next-step-manager-board", managerId],
    enabled: !!managerId,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("v_next_step_manager_board")
        .select("*")
        .eq("manager_user_id", managerId)
        .order("order_index");
      if (error) throw error;
      return (data as BoardRow[]) ?? [];
    },
    staleTime: 30_000,
    refetchInterval: 300_000,
  });

  const totals = useMemo(() => {
    const totalPeople = rows.reduce((a, r) => a + r.person_count, 0);
    const totalStalled = rows.reduce((a, r) => a + r.stalled_count, 0);
    const totalOverWeek = rows.reduce((a, r) => a + r.over_week_count, 0);
    return { totalPeople, totalStalled, totalOverWeek };
  }, [rows]);

  const visibleRows = stalledOnly ? rows.filter((r) => r.stalled_count > 0) : rows;

  return (
    <div className="container mx-auto px-4 py-8 space-y-6 max-w-7xl">
      <PageHeader title="Next Step Board" subtitle="Find people in your downline who need follow-up."
        tone="cool" accent="cyan" icon={<Compass className="size-4" aria-hidden />}
        viewControls={
          <Button type="button" variant={stalledOnly ? "secondary" : "outline"} aria-pressed={stalledOnly}
            onClick={() => setStalledOnly((value) => !value)}>
            <Filter className="size-4" aria-hidden /> Stalled only
          </Button>
        }
        secondaryActions={isAdmin && overrideManager ? (
          <Button type="button" variant="outline" onClick={() => setParams({})}>Back to my board</Button>
        ) : undefined}
      />
      {!isLoading && !isError && (
        <dl className="galaxy-card grid grid-cols-3 divide-x divide-border border">
          {[
            ["People", totals.totalPeople],
            ["Stalled", totals.totalStalled],
            ["Idle over 7 days", totals.totalOverWeek],
          ].map(([label, count]) => (
            <div key={label} className="min-w-0 px-2 py-3 sm:px-4">
              <dt className="text-sm text-muted-foreground">{label}</dt>
              <dd className="galaxy-stat mt-1 text-xl">{count}</dd>
            </div>
          ))}
        </dl>
      )}
      {isError ? (
        <QueryState status="error" label="your downline board" error={error} onRetry={() => void refetch()} />
      ) : isLoading ? (
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2, 3, 4, 5].map((i) => (
            /* stable-key-allow:skeleton */
            <Card key={i} className="h-48 animate-pulse" />
          ))}
        </div>
      ) : visibleRows.length === 0 ? (
        <Card className="p-8 text-center text-muted-foreground">
          {stalledOnly ? "No stalled people match this view." : "No active people in your downline."}
        </Card>
      ) : (
        <div className="grid gap-4 grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
          {visibleRows.map((r) => (
            <Card key={r.stage_key} className="overflow-hidden">
              <div className="h-1" style={{ backgroundColor: r.color_hex }} />
              <CardHeader className="pb-2">
                <CardTitle className="flex items-center justify-between text-sm">
                  <span className="truncate">{r.order_index}. {r.stage_display_name}</span>
                  {r.stalled_count > 0 && (
                    <Badge variant="destructive" className="text-[11px] shrink-0">
                      <AlertTriangle className="h-3 w-3 mr-1" />{r.stalled_count}
                    </Badge>
                  )}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-2">
                <div className="flex items-baseline gap-2">
                  <span className="text-3xl font-bold tabular-nums">{r.person_count}</span>
                  <span className="text-[12px] text-muted-foreground">
                    avg {Math.round(r.avg_days_in_stage ?? 0)}d · max {Math.round(r.max_days_in_stage ?? 0)}d
                  </span>
                </div>
                <ul className="space-y-1 max-h-52 overflow-y-auto text-sm border-t border-border/40 pt-2">
                  {r.persons.slice(0, 12).map((p) => {
                    const id = p.application_id ?? p.agent_id ?? "";
                    const href = p.application_id
                      ? `/dashboard/applicants?focus=${p.application_id}`
                      : `/dashboard/agents/${p.agent_id}`;
                    return (
                      <li
                        key={id}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded px-1.5 py-1",
                          p.is_stalled ? "bg-rose-500/10" : "hover:bg-muted/40",
                        )}
                      >
                        <Link to={href} className="hover:underline truncate text-sm">
                          {p.first_name} {p.last_name}
                        </Link>
                        <span
                          className={cn(
                            "text-[11px] tabular-nums shrink-0",
                            p.is_stalled ? "text-rose-300" : "text-muted-foreground",
                          )}
                        >
                          {Math.round(p.days_in_stage)}d
                        </span>
                      </li>
                    );
                  })}
                  {r.persons.length > 12 && (
                    <li className="text-[11px] text-muted-foreground italic">
                      + {r.persons.length - 12} more
                    </li>
                  )}
                </ul>
              </CardContent>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
