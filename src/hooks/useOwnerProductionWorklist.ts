import { useBusinessToday } from "@/hooks/useBusinessToday";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { OwnerProductionWorklist as Worklist } from "@/lib/ownerProductionWorklist";

export function useOwnerProductionWorklist(start: string, end: string, viewer: string | undefined, enabled: boolean) {
  const today = useBusinessToday();
  return useQuery({
    queryKey: ["owner-production-worklist", start, end, viewer, today],
    enabled,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<Worklist> => {
      const { data, error } = await supabase.rpc("owner_production_worklist", { p_start: start, p_end: end }).abortSignal(signal);
      if (error) throw error;
      if (!data) throw new Error("No worklist received");
      return data as unknown as Worklist;
    },
  });
}
