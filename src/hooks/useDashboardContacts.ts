import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import type { Database } from "@/integrations/supabase/types";

export type ContactCard = Database["public"]["Functions"]["team_dashboard_contacts"]["Returns"][number] & {
  phone?: string | null;
  not_returning_at?: string | null;
  on_track_at?: string | null;
};
type ContactExtra = { agent_id: string; phone: string | null; not_returning_at: string | null; on_track_at?: string | null };
type ContactMap = Record<string, ContactCard>;
export type ContactAction = "talked" | "not_returning" | "returning" | "on_track" | "off_track";

/** An On track mark quiets the row for a week; after that the agent is asked about again. */
export const ON_TRACK_DAYS = 7;
export function isOnTrack(card: Pick<ContactCard, "on_track_at"> | undefined, now = Date.now()): boolean {
  const at = card?.on_track_at ? Date.parse(card.on_track_at) : NaN;
  return Number.isFinite(at) && now - at < ON_TRACK_DAYS * 86_400_000;
}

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
        // Phone, "not coming back" and "on track" are extras: the row still works without them.
        const extras = await supabase.rpc("team_dashboard_contact_extras" as never, {
          p_agent_ids: visible.slice(start, start + 60),
        } as never).abortSignal(signal);
        if (!extras.error && Array.isArray(extras.data)) {
          for (const extra of extras.data as ContactExtra[]) {
            const card = contacts[extra.agent_id];
            if (card) contacts[extra.agent_id] = { ...card, phone: extra.phone, not_returning_at: extra.not_returning_at, on_track_at: extra.on_track_at ?? null };
          }
        }
      }
      return contacts;
    },
  });
}

export async function saveDashboardContact(agentId: string, action: ContactAction) {
  const { data, error } = await supabase.rpc("set_team_dashboard_contact", { p_agent_id: agentId, p_action: action });
  if (error) throw error;
  const card = data as unknown as ContactCard | null;
  const confirmed = action === "on_track" ? Boolean(card?.on_track_at)
    : action === "off_track" ? card?.on_track_at === null
    : Boolean(card?.talked_at);
  if (card?.agent_id !== agentId || !confirmed) {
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
        previous?.[agentId] ? { ...previous, [agentId]: { ...previous[agentId], ...card } } : previous);
      void client.invalidateQueries({ queryKey: ["team-checkins", viewer] });
      void client.invalidateQueries({ queryKey: ["dashboard-contacts", viewer] });
    },
  });
}
