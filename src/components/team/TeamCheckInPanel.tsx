import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { useSaveDashboardContact } from "@/hooks/useDashboardContacts";
import { TeamRecordingLink } from "@/components/team/TeamRecordingLink";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { checkinNextAction, checkinTeam, firefliesTranscriptUrl,
  type TeamCheckin, type TeamCheckinWorkspace } from "@/lib/teamCheckins";
import { teamStage, type TeamMember } from "@/lib/teamList";
import { num, plural, usdOrNull } from "@/lib/teamRoster";
import { errorMessage } from "@/lib/queryState";

export function useTeamCheckins(agentId: string | null, enabled: boolean) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["team-checkins", user?.id, agentId],
    enabled: enabled && !!user?.id,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("team_checkin_workspace", { p_agent_id: agentId });
      if (error) throw error;
      const workspace = data as unknown as TeamCheckinWorkspace;
      if (!workspace || !Array.isArray(workspace.deadlines) || !Array.isArray(workspace.history) || !Array.isArray(workspace.recent_checkins)) {
        throw new Error("The check-in workspace did not load completely.");
      }
      return workspace;
    },
  });
}

export function TeamCheckInPanel({ member, members, today, openPerson }: {
  member: TeamMember; members: readonly TeamMember[]; today: string; openPerson: (id: string) => void;
}) {
  const { row } = member;
  const { user } = useAuth();
  const risk = useSaveDashboardContact(user?.id, row.agent_id);
  const { data, isError, isPending, refetch } = useTeamCheckins(row.agent_id, true);
  const team = checkinTeam(row.agent_id, members);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<TeamCheckin>();
  const [shown, setShown] = useState(12);
  const first = data?.deadlines[0];

  function startCheckIn() {
    setEditing(undefined);
    setOpen(true);
  }

  return <section aria-label="Check-in" className="space-y-3 rounded-xl border border-border bg-muted/30 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-base font-semibold">Check-in</h3>
      <div className="flex flex-wrap gap-2">
        {member.flaggedHighRisk !== undefined && <Button type="button" size="sm" variant="outline" aria-pressed={member.flaggedHighRisk}
          disabled={risk.isPending} onClick={() => risk.mutate(member.flaggedHighRisk ? "clear" : "flag")}>
          {member.flaggedHighRisk ? "Clear high-risk flag" : "Flag high drop-off risk"}
        </Button>}
        <TeamRecordingLink agentId={row.agent_id} />
      </div>
    </div>
    {risk.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(risk.error)}</p>}
    <div className="space-y-1">
      <p className="text-sm font-semibold">Next action</p>
      <p className="text-sm">{first ? `${first.agent_id === row.agent_id ? "" : `${first.name} · `}${first.action}` : checkinNextAction(member, team.roster.length > 0)}</p>
      {first && <p className="text-sm text-muted-foreground">{first.due_on < today ? "Overdue" : first.due_on === today ? "Due today" : "Due"} · {first.due_on}</p>}
      {isPending && <p className="text-sm text-muted-foreground" role="status">Checking deadlines…</p>}
      {isError && <p role="alert" className="text-sm">Deadlines unavailable. <button type="button" className="underline" onClick={() => void refetch()}>Retry</button></p>}
    </div>
    <dl className="grid grid-cols-2 gap-3 rounded-lg border border-border p-3 text-sm">
      <div><dt className="text-muted-foreground">Personal production · 30d</dt><dd className="font-semibold">{usdOrNull(row.l30_alp) ?? "$0"} AP · {plural(num(row.l30_deals), "deal")}</dd></div>
      <div><dt className="text-muted-foreground">Open deadlines</dt><dd className="font-semibold">{data ? `${data.open_count} open · ${data.due_count} due` : "—"}</dd></div>
    </dl>
    {team.roster.length > 0 && <details className="rounded-lg border border-border p-3">
      <summary className="cursor-pointer text-sm font-semibold">Downline · {team.direct} direct · {team.roster.length} total</summary>
      <p className="mt-2 text-sm text-muted-foreground">{usdOrNull(team.ap) ?? "$0"} AP · {plural(team.deals, "deal")} in 30 days</p>
      <ul className="mt-2 divide-y divide-border">
        {team.roster.slice(0, shown).map((person) => {
          const r = person.row;
          const due = data?.deadlines.find((item) => item.agent_id === r.agent_id);
          return <li key={r.agent_id} className="py-2 text-sm">
            <button type="button" className="font-medium underline-offset-4 hover:underline" onClick={() => openPerson(r.agent_id)}>{r.full_name || "Team member"}</button>
            <p className="text-muted-foreground">{teamStage(person, today).label} · {usdOrNull(r.l30_alp) ?? "$0"} AP · {plural(num(r.l30_deals), "deal")}</p>
            {due && <p>{due.action} · {due.due_on}</p>}
          </li>;
        })}
      </ul>
      {team.roster.length > shown && <Button type="button" size="sm" variant="outline" onClick={() => setShown(shown + 12)}>Show more downline</Button>}
    </details>}
    {data && data.open_count > 0 && <details className="rounded-lg border border-border p-3">
      <summary className="cursor-pointer text-sm font-semibold">Deadlines ({data.open_count})</summary>
      <DeadlineList workspace={data} compact />
    </details>}
    {open ? <CheckinForm key={editing?.id ?? "new"} agentId={row.agent_id} today={data?.today ?? today}
      checkin={editing} onClose={() => setOpen(false)} /> : (
      <Button type="button" variant="outline" size="sm" className="min-h-11" onClick={startCheckIn}>Add commitment</Button>
    )}
    {data && data.history.length > 0 && <details className="rounded-lg border border-border p-3">
      <summary className="cursor-pointer text-sm font-semibold">Check-in history ({data.history.length} recent)</summary>
      <ul className="mt-2 divide-y divide-border">
        {data.history.map((item) => {
          const transcript = item.transcript_url ? firefliesTranscriptUrl(item.transcript_url) : null;
          return <li key={item.id} className="space-y-1 py-2 text-sm">
            <p className="font-medium">{item.commitment}</p>
            <p className="text-muted-foreground">{item.completed_at ? "Complete" : "Open"} · Due {item.due_on}</p>
            <div className="flex flex-wrap items-center gap-x-4">
              {transcript && <a href={transcript} target="_blank" rel="noopener noreferrer" className="underline">Fireflies transcript</a>}
              {item.can_edit && <Button type="button" variant="link" size="sm" className="px-0" onClick={() => { setEditing(item); setOpen(true); }}>
                {transcript ? "Edit check-in" : "Link transcript"}
              </Button>}
            </div>
          </li>;
        })}
      </ul>
    </details>}
  </section>;
}

function CheckinForm({ agentId, today, checkin, onClose }: { agentId: string; today: string; checkin?: TeamCheckin; onClose: () => void }) {
  const [id] = useState(() => checkin?.id ?? crypto.randomUUID());
  const [action, setAction] = useState(checkin?.commitment ?? "");
  const [transcript, setTranscript] = useState(checkin?.transcript_url ?? "");
  const client = useQueryClient();
  const invalidLink = Boolean(transcript.trim()) && !firefliesTranscriptUrl(transcript);
  const save = useMutation({
    mutationFn: async (due: string) => {
      const { error } = await supabase.rpc("save_team_checkin", {
        p_agent_id: agentId, p_meeting_id: id, p_due_on: due, p_commitment: action,
        p_transcript_url: firefliesTranscriptUrl(transcript), p_complete: false,
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: ["team-checkins"] });
      onClose();
    },
  });
  return <form aria-label="Save check-in commitment" className="space-y-2" onSubmit={(event) => {
    event.preventDefault();
    if (!invalidLink) save.mutate(String(new FormData(event.currentTarget).get("deadline") ?? ""));
  }}>
    <label className="block text-sm font-medium">Next action
      <Textarea required value={action} maxLength={500} onChange={(event) => setAction(event.target.value)} placeholder="What did you agree they will do?" />
    </label>
    <label className="block text-sm font-medium">Deadline
      <Input name="deadline" type="date" required defaultValue={checkin?.due_on ?? today} min={checkin?.due_on && checkin.due_on < today ? checkin.due_on : today} />
    </label>
    <label className="block text-sm font-medium">Fireflies transcript link (optional)
      <Input type="url" value={transcript} onChange={(event) => setTranscript(event.target.value)} placeholder="https://app.fireflies.ai/view/…" />
    </label>
    {invalidLink && <p role="alert" className="text-sm text-destructive">Enter a Fireflies transcript link.</p>}
    {save.isError && <p role="alert" className="text-sm text-destructive">{errorMessage(save.error)}</p>}
    <div className="flex flex-wrap gap-2">
      <Button type="submit" disabled={save.isPending || !action.trim() || invalidLink}>Save commitment</Button>
      <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>Cancel</Button>
    </div>
  </form>;
}

export function TeamCheckInDeadlines() {
  const query = useTeamCheckins(null, true);
  if (query.isPending) return <p role="status">Loading team deadlines…</p>;
  if (query.isError || !query.data) return <div role="alert">
    <p>Team deadlines could not load.</p>
    <Button type="button" variant="outline" onClick={() => void query.refetch()}>Retry</Button>
  </div>;
  return <section aria-label="Team deadlines" className="rounded-xl border border-border bg-card p-4">
    <h2 className="text-xl font-semibold">Team deadlines</h2>
    <p className="mt-1 text-sm text-muted-foreground">{query.data.open_count} open · {query.data.due_count} due</p>
    <DeadlineList workspace={query.data} />
  </section>;
}

function DeadlineList({ workspace, compact = false }: { workspace: TeamCheckinWorkspace; compact?: boolean }) {
  const client = useQueryClient();
  const complete = useMutation({
    mutationFn: async (item: TeamCheckinWorkspace["deadlines"][number]) => {
      const { error } = await supabase.rpc("save_team_checkin", {
        p_agent_id: item.agent_id, p_meeting_id: item.key, p_commitment: null,
        p_due_on: null, p_transcript_url: null, p_complete: true,
      });
      if (error) throw error;
    },
    onSuccess: async () => { await client.invalidateQueries({ queryKey: ["team-checkins"] }); },
  });
  return <div className="mt-2">
    {workspace.deadlines.length === 0 && <p className="text-sm">No open deadlines.</p>}
    {complete.isError && <p className="text-sm text-destructive" role="alert">{errorMessage(complete.error)}</p>}
    <ul className="divide-y divide-border">
      {workspace.deadlines.map((item) => <li key={item.key} className="flex flex-wrap items-center justify-between gap-2 py-3 text-sm">
        <div className="min-w-0 break-words">
          {compact ? <p className="font-medium">{item.name}</p> : <Link className="font-medium underline" to={`/dashboard/team?view=team&person=${encodeURIComponent(item.agent_id)}`}>{item.name}</Link>}
          <p>{item.action}</p><p className="text-muted-foreground">{item.source} · {item.due_on} · {item.due_on < workspace.today ? "Overdue" : item.due_on === workspace.today ? "Due today" : "Upcoming"}</p>
        </div>
        {item.can_complete && <Button type="button" variant="outline" size="sm" disabled={complete.isPending} onClick={() => complete.mutate(item)}
          aria-label={`Complete commitment for ${item.name}`}>Complete</Button>}
      </li>)}
    </ul>
    {workspace.open_count > workspace.deadlines.length && <p className="text-sm text-muted-foreground">Showing the first {workspace.deadlines.length} deadlines.</p>}
  </div>;
}
