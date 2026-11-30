/**
 * MyDailyStandard (MP-DAILY-STANDARD, 2026-11-29): one producer's own line against the agency floor.
 * Sam: "every producer at least 1 deal a day." Source: fn_my_daily_standard() (self only). The goal
 * number comes from system_settings.producer_deal_goal_daily, never from this file.
 */
import { useQuery } from "@tanstack/react-query";
import { Flag } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";

export type MyDailyStandard = {
  has_agent: boolean;
  today?: string;
  goal?: number;
  deals_today?: number;
  ap_today?: number;
  deals_7d?: number;
  hit?: boolean;
  streak?: number;
};

type RpcFn<T> = (fn: string) => PromiseLike<{ data: T | null; error: { message: string } | null }>;

const MY_DAILY_STANDARD_QUERY_KEY = ["my-daily-standard"] as const;

export function MyDailyStandard() {
  const q = useQuery({
    queryKey: MY_DAILY_STANDARD_QUERY_KEY,
    staleTime: 60_000,
    queryFn: async (): Promise<MyDailyStandard | null> => {
      const { data, error } = await (supabase.rpc as unknown as RpcFn<MyDailyStandard>)("fn_my_daily_standard");
      if (error) throw error;
      return data;
    },
  });

  const d = q.data;
  if (!d || !d.has_agent) return null;
  const goal = d.goal ?? 1;
  const deals = d.deals_today ?? 0;
  const hit = deals >= goal;
  const streak = d.streak ?? 0;

  return (
    <div
      data-testid="my-daily-standard"
      className={cn("flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-sm", hit ? "border-primary/40 bg-primary/5" : "border-border bg-card")}
    >
      <span className="flex items-center gap-2">
        <Flag className="h-4 w-4 text-primary" />
        <span className="font-medium">Today's standard: {goal} deal{goal === 1 ? "" : "s"}</span>
      </span>
      <span className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>{d.deals_7d ?? 0} this week</span>
        {streak > 0 ? <span>{streak}-day streak</span> : null}
        <Badge variant="outline" className={cn("text-[10px]", hit ? "text-primary border-primary/40" : "text-muted-foreground")}>
          {hit ? `${deals} today, standard met` : `${deals} of ${goal} today`}
        </Badge>
      </span>
    </div>
  );
}
