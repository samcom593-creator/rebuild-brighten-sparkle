import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";

export type RosterPerson = { agent_id: string; name: string };
export type Hire = RosterPerson & {
  hire_day: string;
  licensed: boolean;
  active: boolean;
  account_state: "no_login" | "email_pending" | "profile_pending" | "complete" | null;
  has_starter_leads: boolean;
};
type Producer = RosterPerson & { deals_today: number; last_deal: string };

export type DailyRoster = {
  today: string;
  hires_goal: number;
  deals_goal: number;
  production_degraded: boolean;
  hires: Hire[];
  producers: Producer[];
};

function summarizeRoster(roster: DailyRoster) {
  const hiresToday = roster.hires.filter(hire => hire.hire_day === roster.today);
  return {
    ...roster,
    hiresToday,
    licensedHiresToday: hiresToday.filter(hire => hire.licensed).length,
    licensedThisWeek: roster.hires.filter(hire => hire.licensed),
    producersAtGoal: roster.producers.filter(person => person.deals_today >= roster.deals_goal).length,
  };
}

export function useOwnerDailyRoster(today: string, viewer?: string) {
  return useQuery({
    queryKey: ["owner-daily-roster", viewer, today],
    enabled: Boolean(viewer),
    staleTime: 60_000,
    retry: (failures, error) =>
      failures === 0 && typeof error === "object" && error !== null &&
      "code" in error && error.code === "57014" && /statement timeout/i.test(error.message),
    retryDelay: 750,
    select: summarizeRoster,
    queryFn: async ({ signal }): Promise<DailyRoster> => {
      const { data, error } = await supabase.rpc("owner_daily_roster").abortSignal(signal);
      if (error) throw error;
      const roster = data as unknown as DailyRoster | null;
      if (!roster || roster.today !== today || !Array.isArray(roster.hires) || !Array.isArray(roster.producers)) {
        throw new Error("The daily roster is incomplete.");
      }
      return roster;
    },
  });
}
