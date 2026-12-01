import { useBusinessToday } from "@/hooks/useBusinessToday";
import { businessDateKey } from "@/lib/businessClock";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";

export type DashboardFocus = "production" | "training" | "income";

export interface AgentMomentum {
  has_agent: boolean;
  deals_today: number;
  deals_7d?: number;
  licensed_hires_today?: number;
  licensed_hire_goal?: number;
  agency_ap_goal?: number;
  goal: number;
  ap_target: number;
  ap_today: number;
  streak: number;
  personal_deal_goal: number;
  review_goal: number;
  focus: DashboardFocus;
  reviews_today: number;
  review_points_week: number;
  reviewed_call_ids: string[];
  best_day_deals: number;
  previous_best_day_deals: number;
}

export const agentMomentumKey = (userId?: string, day = businessDateKey()) => ["agent-momentum", userId, day] as const;

export function useAgentMomentum(enabled = true) {
  const { user } = useAuth();
  const today = useBusinessToday();
  return useQuery({
    queryKey: agentMomentumKey(user?.id, today),
    enabled: enabled && Boolean(user?.id),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<AgentMomentum>("get_my_agent_momentum");
      if (error) throw error;
      if (!data) throw new Error("Momentum data did not load");
      return data;
    },
  });
}

export async function saveMomentumTargets(deals: number, reviews: number, focus: DashboardFocus) {
  const { data, error } = await looseSupabase.rpc<AgentMomentum>("save_my_agent_momentum_targets", {
    p_deal_goal: deals, p_review_goal: reviews, p_focus: focus,
  });
  if (error) throw error;
  if (!data?.has_agent) throw new Error("The goals were not returned");
  return data;
}

export async function saveCallReview(callId: string, takeaway: string) {
  const { data, error } = await looseSupabase.rpc<{ call_id: string; points_awarded: number }>("record_my_agent_call_review", {
    p_call_id: callId, p_takeaway: takeaway.trim(),
  });
  if (error) throw error;
  if (data?.call_id !== callId) throw new Error("Review receipt missing");
  return data;
}

type ProductionTargets = {
  per_agent_ap: number;
  target_ap: number;
  eligible_agents: number;
  hit_agents: number;
  posted_ap: number;
  agency_baseline_producers: number;
  month_ap: number;
  month_deals: number;
  agents: Array<{ id: string; display_name: string | null; today_ap: number; month_ap: number; month_deals: number }>;
};

export function useProductionTargets(scope: "agency" | "team", enabled = true) {
  const { user } = useAuth();
  const today = useBusinessToday();
  return useQuery({
    queryKey: ["production-targets", scope, user?.id, today],
    enabled: enabled && Boolean(user?.id),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<ProductionTargets>("get_daily_production_targets", { p_scope: scope });
      if (error) throw error;
      if (!data) throw new Error("Production target unavailable");
      return data;
    },
  });
}
