import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { ProductionFollowUpEditor } from "@/components/dashboard/ProductionFollowUpEditor";
import { QueryState, describeQuery } from "@/components/ui/query-state";
import { supabase } from "@/integrations/supabase/client";

interface HireFollowUp {
  agent_id: string;
  name: string;
  manager_name: string | null;
  hire_day: string;
  licensed: boolean;
  active: boolean;
  follow_up_on: string | null;
  follow_up_note: string | null;
}

interface HireRoster {
  today: string;
  hires: HireFollowUp[];
}

export function HireFollowUpRoster({ start, end, viewer }: { start: string; end: string; viewer?: string }) {
  const query = useQuery({
    queryKey: ["owner-hire-followup-roster", viewer, start, end],
    enabled: Boolean(viewer),
    staleTime: 60_000,
    retry: false,
    queryFn: async ({ signal }): Promise<HireRoster> => {
      const { data, error } = await supabase.rpc("owner_hire_followup_roster", {
        p_start: start,
        p_end: end,
      }).abortSignal(signal);
      if (error) throw error;
      const roster = data as unknown as HireRoster;
      if (!roster || typeof roster.today !== "string" || !Array.isArray(roster.hires)) {
        throw new Error("Hire follow-up records were incomplete.");
      }
      return roster;
    },
  });

  return (
    <section aria-label="Hire follow-ups" className="mb-4 space-y-2 rounded-lg border border-border p-3">
      <h3 className="font-semibold">Hire follow-ups</h3>
      <QueryState {...describeQuery(query)} label="hire follow-ups" onRetry={() => void query.refetch()}>
        {query.data && (
          <ul className="divide-y divide-border" aria-label="Confirmed hires">
            {query.data.hires.map((hire) => (
              <li key={hire.agent_id} className="grid gap-2 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
                <div className="min-w-0 break-words text-sm">
                  <Link className="font-semibold underline-offset-4 hover:underline" to={`/dashboard/team?person=${encodeURIComponent(hire.agent_id)}`}>
                    {hire.name}
                  </Link>
                  <p className="text-muted-foreground">
                    {hire.hire_day} · {hire.manager_name ?? "Manager unassigned"} · {hire.licensed ? "Licensed" : "License pending"}
                    {!hire.active && " · Inactive"}
                  </p>
                  {hire.follow_up_on && <p className="mt-1">{hire.follow_up_on} · {hire.follow_up_note}</p>}
                </div>
                {hire.active && (
                  <ProductionFollowUpEditor id={hire.agent_id} name={hire.name} today={query.data.today}
                    due={hire.follow_up_on} note={hire.follow_up_note} />
                )}
              </li>
            ))}
            {query.data.hires.length === 0 && <li className="py-2 text-sm text-muted-foreground">No confirmed hires in this date range.</li>}
          </ul>
        )}
      </QueryState>
    </section>
  );
}
