import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { QueryState, describeQuery } from "@/components/ui/query-state";
import { supabase } from "@/integrations/supabase/client";

type RosterPerson = { agent_id: string; name: string };
type Hire = RosterPerson & {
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

const accountLabels = {
  no_login: "Login pending",
  email_pending: "Email confirmation pending",
  profile_pending: "Profile setup pending",
  complete: "Starter lead grant pending",
} as const;

function hireStatus(hire: Hire) {
  if (!hire.active) return "Inactive";
  if (!hire.licensed) return "License pending";
  if (hire.account_state && hire.account_state !== "complete") return accountLabels[hire.account_state];
  return hire.has_starter_leads ? "Starter leads granted" : accountLabels.complete;
}

function PersonLink({ person }: { person: RosterPerson }) {
  return (
    <Link className="min-w-0 break-words font-semibold underline-offset-4 hover:underline"
      to={`/dashboard/team?person=${encodeURIComponent(person.agent_id)}`}>{person.name}</Link>
  );
}

const listStyle = "max-h-40 overflow-y-auto divide-y divide-border rounded-md border border-border px-2.5 focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary";

function HireList({ hires, label, empty }: { hires: Hire[]; label: string; empty: string }) {
  if (!hires.length) return <p className="text-xs text-muted-foreground">{empty}</p>;
  return (
    <ul className={listStyle} aria-label={label} tabIndex={0}>
      {hires.map((hire) => (
        <li key={hire.agent_id} className="space-y-0.5 py-2 text-sm">
          <PersonLink person={hire} />
          <p className="text-xs text-muted-foreground">{hire.hire_day} · {hireStatus(hire)}</p>
        </li>
      ))}
    </ul>
  );
}

export function OwnerDailyRoster({ today, viewer }: { today: string; viewer?: string }) {
  const query = useQuery({
    queryKey: ["owner-daily-roster", viewer, today],
    enabled: Boolean(viewer),
    staleTime: 60_000,
    retry: false,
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
  const roster = query.data;
  const hiresToday = roster?.hires.filter((hire) => hire.hire_day === roster.today) ?? [];
  const licensedThisWeek = roster?.hires.filter((hire) => hire.licensed) ?? [];

  return (
    <section aria-labelledby="daily-roster-heading" className="min-w-0 rounded-xl border border-border bg-card p-4">
      <h2 id="daily-roster-heading" className="font-bold">Today’s roster</h2>
      <QueryState {...describeQuery(query)} asOf={query.dataUpdatedAt} label="today’s roster" onRetry={() => void query.refetch()}>
        {roster && (
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold">Producers · {roster.producers.length}</h3>
              <p className="text-xs text-muted-foreground">
                {roster.producers.filter((person) => person.deals_today >= roster.deals_goal).length} at goal · {roster.deals_goal} {roster.deals_goal === 1 ? "deal" : "deals"} each
              </p>
              {roster.production_degraded && <p className="text-xs text-muted-foreground">Production feed incomplete.</p>}
              {roster.producers.length > 0 ? (
                <ul className={listStyle} aria-label="All active producers from the last 30 days" tabIndex={0}>
                  {roster.producers.map((producer) => (
                    <li key={producer.agent_id} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-2 text-sm">
                      <PersonLink person={producer} />
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{producer.deals_today} / {roster.deals_goal}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-xs text-muted-foreground">No active producers posted in the last 30 days.</p>}
              <p className="text-xs text-muted-foreground">Everyone who posted in the last 30 days and is still active.</p>
            </div>
            <div className="min-w-0 space-y-2">
              <h3 className="text-sm font-semibold">New agents today · {hiresToday.length}</h3>
              <p className="text-xs text-muted-foreground">{hiresToday.filter((hire) => hire.licensed).length} / {roster.hires_goal} licensed hires</p>
              <HireList hires={hiresToday} label="All confirmed hires today" empty="No confirmed hires today." />
              <h3 className="pt-1 text-sm font-semibold">Licensed hires in the last 7 days · {licensedThisWeek.length}</h3>
              <HireList hires={licensedThisWeek} label="All licensed hires in the last seven days" empty="No licensed hires in the last seven days." />
            </div>
          </div>
        )}
      </QueryState>
    </section>
  );
}
