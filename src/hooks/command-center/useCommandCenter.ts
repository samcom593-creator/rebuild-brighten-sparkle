// Data door for the Command Center screen. The page asks for data when it
// opens, when the tab regains focus and every 5 minutes. No timer of its own:
// react-query's refetchInterval owns the cadence.
import { useQuery } from "@tanstack/react-query";
import { looseSupabase } from "@/lib/looseSupabase";
import type { CcRow } from "@/lib/command-center/types";
import { demoRow } from "@/lib/command-center/demoData";

export const commandCenterKey = (slug?: string | null) => ["command-center", slug ?? "own"] as const;

export interface CommandCenterState {
  data: CcRow | null;
  isLoading: boolean;
  isError: boolean;
  refetch: () => Promise<unknown>;
}

/**
 * Reads the row the signed-in viewer may open: their own by default, or the
 * leader's when a slug is present. `?demo=1` short-circuits to the planted
 * sample row and never touches the database.
 */
export function useCommandCenter(slug?: string | null, demo = false): CommandCenterState {
  const query = useQuery<CcRow | null>({
    queryKey: commandCenterKey(slug),
    enabled: !demo,
    staleTime: 30_000,
    refetchInterval: 300_000,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<CcRow | null>("command_center_get", slug ? { p_slug: slug } : undefined);
      if (error) throw error;
      return data;
    },
  });
  if (demo) {
    return { data: demoRow, isLoading: false, isError: false, refetch: async () => undefined };
  }
  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
  };
}
