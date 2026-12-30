import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

type RpcResult = PromiseLike<{ data: unknown; error: { message: string } | null }>;
export const ownerRpc = supabase.rpc.bind(supabase) as unknown as (fn: string, args?: Record<string, unknown>) => RpcResult;

/** A Galaxy Dialer seat (Sam 2026-12-10: "make sure the galaxy dialer is in lead manager so i can turn off inactivity"). */
export type GalaxySeat = {
  user_id: string; login: string; name: string; on: boolean; can_switch: boolean; inactive: boolean;
  states: number; on_call: boolean; leads_paused: boolean; live_leads: number;
};

export const GALAXY_SEATS_KEY = ["galaxy-seat-board"];

/** Every Galaxy Dialer seat. A failed read is an error, never an empty list: "no seat" must mean no seat. */
export function useGalaxySeats() {
  const { isAdmin } = useAuth();
  return useQuery<GalaxySeat[]>({
    queryKey: GALAXY_SEATS_KEY,
    enabled: isAdmin,
    queryFn: async () => {
      const { data, error } = await ownerRpc("galaxy_seat_board");
      if (error) throw new Error(error.message);
      return Array.isArray(data) ? (data as GalaxySeat[]) : [];
    },
    staleTime: 10_000,
    refetchOnWindowFocus: "always", // the dialer page's switch moves this too
    retry: false,
    refetchInterval: (query) => (query.state.status === "error" && !query.state.data ? false : 30_000),
  });
}
