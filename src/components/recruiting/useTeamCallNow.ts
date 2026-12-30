import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";

import { supabase } from "@/integrations/supabase/client";
import type { OnboardingAgent, OnboardingDashboard } from "@/lib/ownerOnboarding";
import { buildTeamQueue, teamCounts, teamTierOf, toTeamAgent, type AgentContact, type TeamFloorAgent } from "@/lib/teamCallNow";

/**
 * Data for the Call now "My agents" lane (2026-12-09). Two readers, one lane:
 *   owner: owner_onboarding_dashboard() and owner_agent_call_contacts(), every agent.
 *   team:  team_call_floor() and team_agent_call_contacts(), the signed-in team lead's own
 *          downline only, cut down in the database. Someone who leads no team gets lead=false.
 * The rules are in src/lib/teamCallNow.ts.
 */

export type TeamMode = "owner" | "team";

interface FloorData { today: string; agents: OnboardingAgent[]; lead: boolean }

const NO_CONTACTS: ReadonlyMap<string, AgentContact> = new Map();

function chunk<T>(list: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

interface AgentLinkRow { id: string; profile_id: string | null; user_id: string | null; source_application_id: string | null }
interface ProfileRow { id: string; user_id: string | null; phone: string | null; state: string | null }
interface ApplicationRow { id: string; phone: string | null; state: string | null }

const clean = (value: string | null | undefined) => (value && value.trim() ? value.trim() : null);

/** PostgREST and Postgres codes for "this function is not here": the deploy has not reached the database yet. */
const FUNCTION_MISSING = new Set(["PGRST202", "42883"]);

/**
 * A phone number for each agent, from owner_agent_call_contacts(): profile, then application,
 * then contracting intake, then the Ethos call sheet. If the database does not have the
 * function yet, the browser reads the first two itself so the lane still works.
 */
async function loadAgentContacts(ids: readonly string[], mode: TeamMode): Promise<Map<string, AgentContact>> {
  const out = new Map<string, AgentContact>();
  for (const part of chunk(ids, 400)) {
    const { data, error } = mode === "owner"
      ? await supabase.rpc("owner_agent_call_contacts", { p_agent_ids: part })
      : await supabase.rpc("team_agent_call_contacts", { p_agent_ids: part });
    if (error) {
      if (FUNCTION_MISSING.has(error.code ?? "")) return loadAgentContactsFromTables(ids);
      throw error;
    }
    for (const row of data ?? []) out.set(row.agent_id, { phone: clean(row.phone), state: clean(row.state), hasLogin: row.has_login });
  }
  return out;
}

/** The fallback: their profile first, else the application they came in on. */
async function loadAgentContactsFromTables(ids: readonly string[]): Promise<Map<string, AgentContact>> {
  const out = new Map<string, AgentContact>();
  if (ids.length === 0) return out;
  const links: AgentLinkRow[] = [];
  for (const part of chunk(ids, 60)) {
    const { data, error } = await supabase.from("agents").select("id, profile_id, user_id, source_application_id").in("id", part);
    if (error) throw error;
    links.push(...((data ?? []) as unknown as AgentLinkRow[]));
  }
  const profileIds = [...new Set(links.flatMap((l) => (l.profile_id ? [l.profile_id] : [])))];
  const userIds = [...new Set(links.flatMap((l) => (l.user_id ? [l.user_id] : [])))];
  const appIds = [...new Set(links.flatMap((l) => (l.source_application_id ? [l.source_application_id] : [])))];
  const byProfile = new Map<string, ProfileRow>();
  const byUser = new Map<string, ProfileRow>();
  const byApp = new Map<string, ApplicationRow>();
  for (const part of chunk(profileIds, 60)) {
    const { data, error } = await supabase.from("profiles").select("id, user_id, phone, state").in("id", part);
    if (error) throw error;
    for (const p of (data ?? []) as unknown as ProfileRow[]) byProfile.set(p.id, p);
  }
  for (const part of chunk(userIds, 60)) {
    const { data, error } = await supabase.from("profiles").select("id, user_id, phone, state").in("user_id", part);
    if (error) throw error;
    for (const p of (data ?? []) as unknown as ProfileRow[]) if (p.user_id) byUser.set(p.user_id, p);
  }
  for (const part of chunk(appIds, 60)) {
    const { data, error } = await supabase.from("applications").select("id, phone, state").in("id", part);
    if (error) throw error;
    for (const a of (data ?? []) as unknown as ApplicationRow[]) byApp.set(a.id, a);
  }
  for (const link of links) {
    const profile = (link.profile_id ? byProfile.get(link.profile_id) : undefined) ?? (link.user_id ? byUser.get(link.user_id) : undefined);
    const app = link.source_application_id ? byApp.get(link.source_application_id) : undefined;
    out.set(link.id, {
      phone: clean(profile?.phone) ?? clean(app?.phone),
      state: clean(profile?.state) ?? clean(app?.state),
      hasLogin: Boolean(link.user_id ?? profile?.user_id),
    });
  }
  return out;
}

/** Everything the lane (and the page's lane switch and goal bar) needs. */
export function useTeamCallNow(userId: string | undefined, enabled: boolean, mode: TeamMode = "owner") {
  const [done, setDone] = useState<ReadonlySet<string>>(() => new Set());
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());

  // Same key and shape as the owner onboarding page, so the two share one cached read.
  const ownerRead = useQuery({
    queryKey: ["owner-onboarding-dashboard", userId],
    enabled: enabled && mode === "owner" && Boolean(userId),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const { data, error } = await supabase.rpc("owner_onboarding_dashboard").abortSignal(signal);
      if (error) throw error;
      const payload = data as unknown as OnboardingDashboard;
      if (!payload || !Array.isArray(payload.agents) || !Array.isArray(payload.unmatched)) throw new Error("Onboarding data was incomplete.");
      return payload;
    },
  });
  const teamRead = useQuery({
    queryKey: ["recruit-call-now", "team-call-floor", userId],
    enabled: enabled && mode === "team" && Boolean(userId),
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<FloorData> => {
      const { data, error } = await supabase.rpc("team_call_floor").abortSignal(signal);
      if (error) {
        // The database does not have the function yet: nobody leads a team as far as this screen knows.
        if (FUNCTION_MISSING.has(error.code ?? "")) return { today: "", agents: [], lead: false };
        throw error;
      }
      const payload = data as unknown as { lead?: boolean; today?: string; agents?: TeamFloorAgent[] } | null;
      if (!payload || !Array.isArray(payload.agents)) throw new Error("Team data was incomplete.");
      return { today: payload.today ?? "", agents: payload.agents.map(toTeamAgent), lead: payload.lead === true };
    },
  });
  const dashboard = mode === "owner" ? ownerRead : teamRead;
  const lead = mode === "owner" ? Boolean(ownerRead.data) : teamRead.data?.lead === true;

  const agents = dashboard.data?.agents;
  const today = dashboard.data?.today ?? "";
  const stuckIds = useMemo(() => (agents ?? []).filter((a) => teamTierOf(a) !== null).map((a) => a.id).sort(), [agents]);

  const contacts = useQuery({
    queryKey: ["recruit-call-now", "agent-contacts", mode, stuckIds],
    enabled: enabled && stuckIds.length > 0,
    staleTime: 10 * 60_000,
    refetchOnWindowFocus: false,
    queryFn: () => loadAgentContacts(stuckIds, mode),
  });

  // Nobody stuck means no numbers to look up: the lane is ready with an empty book.
  const book = agents && stuckIds.length === 0 ? NO_CONTACTS : contacts.data;
  const ready = Boolean(agents && book);
  const queue = useMemo(
    () => (agents && book ? buildTeamQueue(agents, book, today, { done, skipped }) : []),
    [agents, book, today, done, skipped],
  );
  const counts = useMemo(
    () => (agents && book ? teamCounts(agents, book, today, done) : null),
    [agents, book, today, done],
  );

  return {
    mode,
    /** Owner: the read worked. Team: the signed-in user leads a team. */
    lead,
    today,
    queue,
    counts,
    ready,
    loading: enabled && (dashboard.isLoading || (stuckIds.length > 0 && contacts.isLoading)),
    error: dashboard.error ?? contacts.error ?? null,
    refetch: () => { void dashboard.refetch(); void contacts.refetch(); },
    markDone: (id: string) => setDone((prev) => new Set(prev).add(id)),
    skip: (id: string) => setSkipped((prev) => new Set(prev).add(id)),
  };
}

export type TeamCallNow = ReturnType<typeof useTeamCallNow>;
