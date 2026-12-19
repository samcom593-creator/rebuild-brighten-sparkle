import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";

/**
 * Scripts are open to everyone on the team. Training never gates the job (Sam 2026-12-04: admission is team
 * membership), so this no longer reads v_training_required_completion. On 2026-12-18 that gate locked 129 of 142
 * active agents (88 of them licensed) out of the page Help Center sends them to.
 *
 * The scripts packet EMAIL is separate and unchanged: fn_enqueue_scripts_packet still sends it after hire plus
 * required training. Nothing here enqueues or suppresses it.
 *
 * States:
 *   staff       admin, manager, VA: always open.
 *   unlocked    the signed-in person has an agents row: open.
 *   not_on_team signed in, and we read that there is no agents row (an applicant). Shown a next step, not a lock.
 *   unknown     the lookup failed. The page fails OPEN on this: sales_scripts is readable by policy, and a real
 *               agent must never be locked out by a network blip.
 */
export type ScriptsAccessState = "loading" | "staff" | "unlocked" | "not_on_team" | "unknown";

export function useScriptsUnlocked(): { state: ScriptsAccessState } {
  const { user, isAdmin, isManager, isVa, isVaManager } = useAuth();
  const staff = Boolean(isAdmin || isManager || isVa || isVaManager);
  const q = useQuery({
    enabled: Boolean(user?.id) && !staff,
    queryKey: ["scripts-access", user?.id],
    staleTime: 60_000,
    queryFn: async () => {
      const agents = await supabase.from("agents").select("id").eq("user_id", user!.id).is("canonical_agent_id", null).limit(1);
      if (agents.error) throw agents.error;
      return Boolean(agents.data?.[0]?.id);
    },
  });
  if (staff) return { state: "staff" };
  if (q.isLoading) return { state: "loading" };
  if (q.isError) return { state: "unknown" };
  return { state: q.data ? "unlocked" : "not_on_team" };
}

/** The library renders for every state except loading and a confirmed non-team account. */
export function scriptsLibraryOpen(state: ScriptsAccessState): boolean {
  return state === "staff" || state === "unlocked" || state === "unknown";
}
