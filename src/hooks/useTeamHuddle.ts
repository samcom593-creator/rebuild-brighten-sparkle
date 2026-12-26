import { useQuery } from "@tanstack/react-query";
import { useOptionalAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { parseTeamHuddle, TEAM_HUDDLE_DEFAULT, TEAM_HUDDLE_SETTING_KEY, type TeamHuddle } from "@/lib/teamHuddle";

/**
 * The team huddle every agent-facing screen shows, read from system_settings.team_huddle (the same
 * non-secret settings read path src/hooks/useFirstStepLinks.ts uses; RLS lets any signed-in person read it).
 * Signed out, unset, unreadable or malformed: the built-in default, which is Sam's calendar. The line is
 * never blank and never waits on the network.
 */
export function useTeamHuddle(): { huddle: TeamHuddle; fromSetting: boolean } {
  const auth = useOptionalAuth();
  const signedIn = Boolean(auth?.user?.id);
  const { data } = useQuery({
    queryKey: ["team-huddle"],
    enabled: signedIn,
    staleTime: 30 * 60_000,
    retry: 1,
    queryFn: async (): Promise<TeamHuddle | null> => {
      const { data: rows, error } = await supabase.from("system_settings").select("value").eq("key", TEAM_HUDDLE_SETTING_KEY).limit(1);
      if (error) throw error;
      return parseTeamHuddle(rows?.[0]?.value ?? null);
    },
  });
  return signedIn && data ? { huddle: data, fromSetting: true } : { huddle: TEAM_HUDDLE_DEFAULT, fromSetting: false };
}
