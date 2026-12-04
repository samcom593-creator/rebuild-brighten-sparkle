import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

export type ContactCard = Database["public"]["Functions"]["team_dashboard_contacts"]["Returns"][number];
type ContactMap = Record<string, ContactCard>;
export type ContactAction = "talked" | "flag" | "clear";

export function useDashboardContacts(viewer: string | undefined, ids: string[]) {
  const visible = Array.from(new Set(ids)).sort();
  return useQuery({
    queryKey: ["dashboard-contacts", viewer, visible],
    enabled: !!viewer && visible.length > 0,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<ContactMap> => {
      const contacts: ContactMap = {};
      for (let start = 0; start < visible.length; start += 60) {
        const { data, error } = await supabase.rpc("team_dashboard_contacts", {
          p_agent_ids: visible.slice(start, start + 60),
        }).abortSignal(signal);
        if (error) throw error;
        if (!Array.isArray(data)) throw new Error("Contact details unavailable.");
        for (const card of data) contacts[card.agent_id] = card;
      }
      return contacts;
    },
  });
}

export async function saveDashboardContact(agentId: string, action: ContactAction) {
  const { data, error } = await supabase.rpc("set_team_dashboard_contact", { p_agent_id: agentId, p_action: action });
  if (error) throw error;
  const card = data as unknown as ContactCard | null;
  if (card?.agent_id !== agentId || typeof card.high_risk !== "boolean" ||
    (action === "talked" ? !card.talked_at : card.high_risk !== (action === "flag"))) {
    throw new Error("Galaxy could not confirm the update. Reopen the row to check it.");
  }
  return card;
}

export function useSaveDashboardContact(viewer: string | undefined, agentId: string) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (action: ContactAction) => saveDashboardContact(agentId, action),
    onSuccess: (card) => {
      client.setQueriesData<ContactMap>({ queryKey: ["dashboard-contacts", viewer] }, (previous) =>
        previous?.[agentId] ? { ...previous, [agentId]: card } : previous);
      void client.invalidateQueries({ queryKey: ["team-checkins", viewer] });
      void client.invalidateQueries({ queryKey: ["dashboard-contacts", viewer] });
    },
  });
}
