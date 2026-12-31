import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import type { LeadAccessStatus, WorkflowRpc } from "@/integrations/supabase/workflow-rpcs";

export const leadAccessKey = (userId?: string) => ["lead-access", userId] as const;

async function readLeadAccess(): Promise<LeadAccessStatus> {
  const { data, error } = await (supabase.rpc as unknown as WorkflowRpc)("galaxy_lead_access");
  if (error) throw new Error(error.message);
  const booleans = ["allowed", "workspace_eligible", "license_verified", "license_required", "course_complete", "course_required", "has_recorded_sale"] as const;
  if (!data || booleans.some(key => typeof data[key] !== "boolean") ||
      !Number.isSafeInteger(data.course_passed_count) || data.course_passed_count < 0 || data.course_passed_count > 6 ||
      (data.allowed && (!data.workspace_eligible || (data.license_required && !data.license_verified) ||
        (data.course_required && !data.course_complete)))) {
    throw new Error("Galaxy could not verify your lead access.");
  }
  return data;
}

/** Asks for clearance while the page is still loading. The gate reuses this answer and still decides what opens. */
export async function warmLeadAccess(userId: string): Promise<void> {
  const { queryClient } = await import("@/shared/api/queryClient");
  await queryClient.prefetchQuery({ queryKey: leadAccessKey(userId), queryFn: readLeadAccess, staleTime: 30_000, retry: 1 });
}

/** Admission comes from the server; browser events only ask it to check again. */
export function useLeadAccess(enabled = true) {
  const { user } = useAuth();
  const client = useQueryClient();
  const userId = user?.id;
  const query = useQuery({
    queryKey: leadAccessKey(userId),
    queryFn: readLeadAccess,
    enabled: enabled && Boolean(userId),
    staleTime: 30_000,
    // Every opening asks again, except seconds after warmLeadAccess already did.
    refetchOnMount: (current) => Date.now() - current.state.dataUpdatedAt < 10_000 ? false : "always",
    refetchOnWindowFocus: true,
    // An owner pause has to reach a tab that is already open, not only the next visit.
    refetchInterval: 60_000,
    retry: 1,
  });

  useEffect(() => {
    if (!enabled || !userId) return;
    const refresh = (receipt: unknown) => {
      if (!receipt || typeof receipt !== "object" || !("userId" in receipt) || receipt.userId !== userId) return;
      void client.invalidateQueries({ queryKey: leadAccessKey(userId), exact: true });
    };
    const completed = (event: Event) => refresh((event as CustomEvent<unknown>).detail);
    const stored = (event: StorageEvent) => {
      if (event.key !== "galaxy-training-finished" || !event.newValue) return;
      try { refresh(JSON.parse(event.newValue)); } catch { return; }
    };
    window.addEventListener("galaxy-training-finished", completed);
    window.addEventListener("storage", stored);
    return () => {
      window.removeEventListener("galaxy-training-finished", completed);
      window.removeEventListener("storage", stored);
    };
  }, [client, enabled, userId]);

  return query;
}
