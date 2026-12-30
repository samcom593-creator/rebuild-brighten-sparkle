import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { partRows } from "@/lib/productionMetrics";
import type { AgentActivity } from "@/lib/teamActivity";

export const TEAM_ACTIVITY_SOURCE = "crm_agent_activity";

/**
 * Who on the roster sold, signed in or used the site in the last 60 days (crm_agent_activity(), owner
 * 2026-12-09). Read apart from the roster, like the profile facts: if this read fails the team page
 * still lists everyone and simply offers no Active / Quiet choice.
 */
export function useTeamActivity(enabled: boolean) {
  return useQuery({
    queryKey: ["crm-agent-activity"],
    enabled,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Map<string, AgentActivity>> => {
      const result = await supabase.rpc(TEAM_ACTIVITY_SOURCE as never);
      const rows = partRows<AgentActivity>(TEAM_ACTIVITY_SOURCE, result);
      return new Map(rows.map((row) => [row.agent_id, row] as const));
    },
  });
}
