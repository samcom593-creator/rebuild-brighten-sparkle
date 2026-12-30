import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { parseMoneyBoard, type MoneyBoardData } from "@/lib/moneyBoard";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

/** One RPC call through the untyped client: the money functions are newer than the generated types. */
export async function moneyRpc<T = unknown>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as T;
}

/**
 * The signed-in agent's money lines (or one agent an admin or upline may read). Finances and the dashboard
 * share this key, so opening one after the other does not ask the server twice. null = no agent record.
 */
export function useMoneyBoard(agentId?: string | null, enabled = true) {
  const { user } = useAuth();
  return useQuery<MoneyBoardData | null>({
    queryKey: ["galaxy-money-board", user?.id ?? null, agentId ?? "me"],
    enabled: Boolean(user?.id) && enabled,
    queryFn: async () => parseMoneyBoard(await moneyRpc("galaxy_money_board", agentId ? { p_agent_id: agentId } : {})),
    staleTime: 60_000,
    retry: 1,
  });
}
