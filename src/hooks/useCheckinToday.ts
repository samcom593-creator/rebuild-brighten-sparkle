import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { readCheckinStatus, type CheckinStatus } from "@/lib/agentRhythm";

export const CHECKIN_TODAY_QUERY_KEY = "galaxy-checkin-today";

/**
 * Today's morning check-in state (galaxy_checkin_today), shared by the check-in dialog and the Home
 * "Today" card so both read one cached answer. Every active agent login is eligible (2026-12-19).
 */
export function useCheckinToday(enabled = true) {
  const { user } = useAuth();
  const userId = user?.id;
  return useQuery({
    queryKey: [CHECKIN_TODAY_QUERY_KEY, userId],
    enabled: Boolean(userId) && enabled,
    queryFn: async (): Promise<CheckinStatus> => {
      const { data, error } = await supabase.rpc("galaxy_checkin_today" as never);
      if (error) throw error;
      return readCheckinStatus(data);
    },
    staleTime: 30 * 60_000,
    retry: false,
  });
}
