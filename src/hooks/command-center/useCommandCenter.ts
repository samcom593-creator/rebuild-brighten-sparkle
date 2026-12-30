// Data door for the Command Center screen. The page asks for data when it
// opens, when the tab regains focus and every 5 minutes. No timer of its own:
// react-query's refetchInterval owns the cadence.
import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { looseSupabase } from "@/lib/looseSupabase";
import type { CcRow } from "@/lib/command-center/types";
import { demoRow } from "@/lib/command-center/demoData";

export const commandCenterKey = (slug?: string | null) => ["command-center", slug ?? "own"] as const;

export interface CommandCenterState {
  data: CcRow | null;
  isLoading: boolean;
  isError: boolean;
  refetch: () => Promise<unknown>;
  /** Saves the owner's answer to a card; rejects when it was not saved. */
  answer: (cardId: string, answer: string) => Promise<void>;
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
  const queryClient = useQueryClient();
  // Sample mode answers live on this screen only.
  const [demoAnswers, setDemoAnswers] = useState<Record<string, string>>({});
  const rowSlug = query.data?.slug;

  const answer = useCallback(
    async (cardId: string, value: string) => {
      if (demo) {
        setDemoAnswers((current) => ({ ...current, [cardId]: value }));
        return;
      }
      if (!rowSlug) throw new Error("No command center to answer.");
      // The RPC catalog guard cannot read a typed call, and its catalog gains this function only once
      // the migration is live. Until then src/tests/command-center/contract.test.ts checks the arguments.
      const { error } = await looseSupabase.rpc<null>("command_center_answer", { p_slug: rowSlug, p_card_id: cardId, p_answer: value });
      if (error) throw error;
      const queryKey = commandCenterKey(slug);
      // A read that started before the save would bring the old answer back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<CcRow | null>(queryKey, (row) => (row ? { ...row, answers: { ...row.answers, [cardId]: value } } : row));
    },
    [demo, queryClient, rowSlug, slug],
  );

  if (demo) {
    return { data: { ...demoRow, answers: demoAnswers }, isLoading: false, isError: false, refetch: async () => undefined, answer };
  }
  return {
    data: query.data ?? null,
    isLoading: query.isLoading,
    isError: query.isError,
    refetch: query.refetch,
    answer,
  };
}
