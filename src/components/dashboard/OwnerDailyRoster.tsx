import { Link } from "react-router-dom";
import { QueryState, describeQuery } from "@/components/ui/query-state";
import { GoalBubbles } from "./GoalBubbles";
import type { Hire, RosterPerson, useOwnerDailyRoster } from "@/hooks/useOwnerDailyRoster";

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

export function OwnerDailyRoster({ query }: { query: ReturnType<typeof useOwnerDailyRoster> }) {
  const roster = query.data;
  return (
    <section aria-labelledby="daily-roster-heading" className="min-w-0 rounded-xl border border-border bg-card p-4">
      <h2 id="daily-roster-heading" className="font-bold">Today’s roster</h2>
      <QueryState {...describeQuery(query)} asOf={query.dataUpdatedAt} label="today’s roster" onRetry={() => void query.refetch()}>
        {roster && (
          <div className="mt-3 grid gap-4 sm:grid-cols-2">
            <div className="min-w-0 space-y-2">
              <h3 id="daily-roster-producers" tabIndex={-1} className="scroll-mt-20 text-sm font-semibold">Producers · {roster.producers.length}</h3>
              <p className="text-xs text-muted-foreground">
                {roster.producersAtGoal} at goal · {roster.deals_goal} {roster.deals_goal === 1 ? "deal" : "deals"} each
              </p>
              {roster.production_degraded && <p className="text-xs text-muted-foreground">Some sources have no recent deal posts. Verify missing deals before following up.</p>}
              {roster.producers.length > 0 ? (
                <ul className={listStyle} aria-label="All active producers from the last 30 days" tabIndex={0}>
                  {roster.producers.map((producer) => (
                    <li key={producer.agent_id} className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 py-2 text-sm">
                      <PersonLink person={producer} />
                      <div className="galaxy-person-deals flex shrink-0 items-center gap-2">
                        <GoalBubbles actual={producer.deals_today} goal={roster.deals_goal} label={`${producer.name} posted deals`} />
                        <span className="text-xs tabular-nums text-muted-foreground">{producer.deals_today} / {roster.deals_goal}</span>
                      </div>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-xs text-muted-foreground">No active producers posted in the last 30 days.</p>}
              <p className="text-xs text-muted-foreground">Everyone who posted in the last 30 days and is still active.</p>
            </div>
            <div className="min-w-0 space-y-2">
              <h3 id="daily-roster-hires" tabIndex={-1} className="scroll-mt-20 text-sm font-semibold">New agents today · {roster.hiresToday.length}</h3>
              <p className="text-xs text-muted-foreground">{roster.licensedHiresToday} / {roster.hires_goal} licensed hires</p>
              <HireList hires={roster.hiresToday} label="All confirmed hires today" empty="No confirmed hires today." />
              <h3 className="pt-1 text-sm font-semibold">Licensed hires in the last 7 days · {roster.licensedThisWeek.length}</h3>
              <HireList hires={roster.licensedThisWeek} label="All licensed hires in the last seven days" empty="No licensed hires in the last seven days." />
            </div>
          </div>
        )}
      </QueryState>
    </section>
  );
}
