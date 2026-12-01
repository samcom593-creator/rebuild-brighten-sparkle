import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { BUSINESS_TIMEZONE } from "@/lib/dateUtils";
import { resolveAgentNames } from "@/shared/api/agentDisplayNames";
import {
  APPLICATION_READ_CAP,
  boardWindowInstants,
  groupRecruiting,
  rollUpCanonical,
  previousGrowthWindow,
  isRecruitingCohortRow,
  type BoardWindow,
  type RecruitingApp,
  type RecruitingKind,
  type RecruitingTotal,
} from "@/lib/leaderboardBoard";

export interface RecruitingBoardRow extends RecruitingTotal {
  rank: number;
  priorRank?: number | null;
  name: string;
  avatarUrl: string | null;
}

export interface RecruitingBoard {
  rows: RecruitingBoardRow[];
  /** True when the read hit PostgREST's row cap, so some applications may be missing. */
  capped: boolean;
}

function useGrowthRange(window: BoardWindow, customInstants?: { startIso: string; endIso: string } | null) {
  const todayKey = useBusinessToday(BUSINESS_TIMEZONE);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- todayKey refreshes named windows at midnight
  return useMemo(
    () => (window === "custom" ? customInstants ?? null : boardWindowInstants(window)),
    [window, customInstants?.startIso, customInstants?.endIso, todayKey],
  );
}

/**
 * The Recruiting and Referrals boards (leaders only), read the way the leaderboard read them
 * before OVERHAUL-leaderboards: applications created in the window, scoped by the reader's own
 * row-level access. A failed read throws, so the page says it could not load instead of showing
 * an empty board.
 */
export function useRecruitingBoard(
  kind: RecruitingKind,
  window: BoardWindow,
  enabled: boolean,
  customInstants?: { startIso: string; endIso: string } | null,
) {
  const { user } = useAuth();
  const range = useGrowthRange(window, customInstants);
  return useQuery({
    queryKey: ["leaderboard", "recruiting", user?.id, kind, range?.startIso ?? "pending", range?.endIso ?? "pending"],
    enabled: enabled && !!user && range !== null,
    staleTime: 60_000,
    queryFn: async (): Promise<RecruitingBoard> => {
      const read = ({ startIso, endIso }: { startIso: string; endIso: string }) => {
        let request = supabase
          .from("applications")
          .select("referral_recruiter_id, referral_manager_id, recruiter_id, assigned_agent_id, status, license_status, contracted_at, first_deal_at, source, referral_source, utm_source")
          .eq("record_type", "application")
          .or("is_duplicate.is.null,is_duplicate.eq.false")
          .gte("created_at", startIso)
          .lt("created_at", endIso)
          .is("terminated_at", null);
        if (kind === "referrals") request = request.not("referral_manager_id", "is", null);
        return request;
      };
      const [current, prior] = await Promise.all([read(range!), read(previousGrowthWindow(range!))]);
      if (current.error) throw current.error;
      const list = (current.data ?? []) as RecruitingApp[];
      const capped = list.length >= APPLICATION_READ_CAP;
      const grouped = groupRecruiting(list.filter(isRecruitingCohortRow), kind);
      if (grouped.length === 0) return { rows: [], capped };

      const priorList = (prior.data ?? []) as RecruitingApp[];
      const canCompare = !capped && !prior.error && priorList.length < APPLICATION_READ_CAP;
      const previousGrouped = canCompare ? groupRecruiting(priorList.filter(isRecruitingCohortRow), kind) : [];
      const ownerIds = [...new Set([...grouped, ...previousGrouped].map((g) => g.ownerId))];
      const canonicalRows: Array<{ agent_id: string | null; canonical_agent_id: string | null }> = [];
      for (let offset = 0; offset < ownerIds.length; offset += 100) {
        const { data: canon, error: canonError } = await supabase
          .from("v_agent_canonical_map")
          .select("agent_id, canonical_agent_id")
          .in("agent_id", ownerIds.slice(offset, offset + 100));
        if (canonError) throw canonError;
        canonicalRows.push(...(canon ?? []));
      }
      const rolled = rollUpCanonical(grouped, canonicalRows);
      const previousRanks = new Map(rollUpCanonical(previousGrouped, canonicalRows).map((row, index) => [row.ownerId, index + 1]));

      const { data: agents, error: agentsError } = await supabase
        .from("agents")
        .select("id, user_id, display_name")
        .in("id", rolled.map((r) => r.ownerId));
      if (agentsError) throw agentsError;
      const names = await resolveAgentNames((agents ?? []) as Array<{ id: string; user_id: string | null; display_name: string | null }>);

      return {
        capped,
        rows: rolled.map((row, index) => {
          const resolved = names.get(row.ownerId);
          return { ...row, rank: index + 1, priorRank: canCompare ? previousRanks.get(row.ownerId) ?? null : undefined, name: resolved?.name ?? "—", avatarUrl: resolved?.avatarUrl ?? null };
        }),
      };
    },
  });
}


export interface AgencyGrowthRow {
  agency_id: string;
  agency_name: string;
  rank: number;
  prior_rank: number | null;
  recruits: number;
  direct_count: number;
  indirect_count: number;
  hires: number;
  direct_hires: number;
  referrals: number;
}

export function useAgencyGrowthBoard(window: BoardWindow, customInstants?: { startIso: string; endIso: string } | null) {
  const { user } = useAuth();
  const range = useGrowthRange(window, customInstants);
  return useQuery({
    queryKey: ["leaderboard", "agency-growth", user?.id, range?.startIso ?? "pending", range?.endIso ?? "pending"],
    enabled: !!user && range !== null,
    staleTime: 60_000,
    queryFn: async (): Promise<AgencyGrowthRow[]> => {
      const { data, error } = await supabase.rpc("leaderboard_agency_growth" as never, {
        p_start: range!.startIso,
        p_end: range!.endIso,
      } as never);
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error("The agency growth data was unavailable.");
      return data as AgencyGrowthRow[];
    },
  });
}
