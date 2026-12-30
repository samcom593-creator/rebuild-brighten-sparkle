import { useQuery } from "@tanstack/react-query";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { useAuth } from "@/hooks/useAuth";
import { useProductionRealtime } from "@/hooks/useProductionRealtime";
import { supabase } from "@/integrations/supabase/client";
import { looseSupabase } from "@/lib/looseSupabase";
import { producerWorkspaceSchema, type ProducerWorkspace } from "@/lib/producerWorkspace";

export function useProducerWorkspace(agentId?: string | null, enabled = true) {
  const today = useBusinessToday();
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ["producer-workspace", agentId, user?.id, today], enabled: Boolean(agentId && user?.id) && enabled,
    staleTime: 120_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc("producer_month_workspace", { p_agent_id: agentId });
      if (error) throw error;
      const workspace = producerWorkspaceSchema.parse(data);
      if (workspace.agent_id !== agentId) throw new Error("Personal production could not be verified for this producer.");
      return workspace;
    },
  });
  useProductionRealtime(() => { if (agentId && user?.id && enabled) void query.refetch({ cancelRefetch: false }); }, 800);
  return query;
}

/** The dashboard target includes an agency minimum. Coaching needs the saved amount. */
export function useRecordedProductionGoal(workspace?: ProducerWorkspace) {
  const { user } = useAuth();
  const assigned = workspace?.target_source === "assigned_personal_goal";
  return useQuery({
    queryKey: ["recorded-production-goal", user?.id, workspace?.agent_id, workspace?.period_start, workspace?.period_end],
    enabled: Boolean(user?.id && assigned),
    staleTime: 120_000,
    queryFn: async () => {
      if (!workspace || !assigned) return null;
      const { data, error } = await supabase.from("team_goals").select("personal_ap_goal")
        .eq("agent_id", workspace.agent_id)
        .eq("period_start", workspace.period_start)
        .eq("period_end", workspace.period_end)
        .limit(2);
      if (error) throw error;
      if (data?.length !== 1) return null;
      const goal = data[0].personal_ap_goal;
      return goal > 0 ? goal : null;
    },
  });
}
