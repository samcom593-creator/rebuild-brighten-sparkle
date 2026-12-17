import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";

export function useCanReviewTeamRecordings(): boolean {
  const { user } = useAuth();
  const access = useQuery({
    queryKey: ["can-review-team-recordings", user?.id],
    enabled: !!user,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<boolean>("can_review_team_recordings");
      if (error) throw error;
      return data === true;
    },
  });
  return access.data === true;
}
