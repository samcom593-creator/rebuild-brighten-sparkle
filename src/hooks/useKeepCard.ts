import { useQuery } from "@tanstack/react-query";
import { useOptionalAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { KEEP_CARD_QUERY_KEY, parseKeepCard, type KeepCardData } from "@/lib/keepCard";

/**
 * The signed-in hire's Keep card (MP-316 part 1). One call, shared by every reader through the query key.
 * `card` is null while loading, when the switch is off, for anyone who is not a Keep hire in the Keep
 * window, and on any error. A null card means Home renders exactly what it rendered before.
 */
export function useKeepCard(enabled = true): { card: KeepCardData | null; settled: boolean; refetch: () => void } {
  const auth = useOptionalAuth();
  const userId = auth?.user?.id;
  const q = useQuery({
    queryKey: [...KEEP_CARD_QUERY_KEY, userId],
    enabled: enabled && Boolean(userId),
    staleTime: 60_000,
    retry: 1,
    queryFn: async (): Promise<KeepCardData | null> => {
      const { data, error } = await looseSupabase.rpc("keep_card");
      if (error) throw error;
      return parseKeepCard(data);
    },
  });
  return { card: q.data ?? null, settled: !userId || q.isSuccess || q.isError, refetch: () => void q.refetch() };
}
