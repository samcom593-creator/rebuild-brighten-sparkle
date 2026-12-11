// Lead training (Sam 2026-12-09): "see who's actively in training and who needs leads", then tap to send
// them leads, with a group setting for each portion. Agents check in from Home (LeadTrainingCheckIn).
// Sends reuse Lead Manager's own calls (lead_view_pause_set, lead_pool_assign), one agent at a time.
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { cn } from "@/lib/utils";
import {
  GROUP_LABEL, PACK_SIZES, TIERS, clockLabel, groupRecipients, needsLeads, packFilters, sendBlocker,
  type LeadTrainingAgent, type LeadTrainingBoard, type LeadTrainingGroup, type LeadTrainingGroupKey,
} from "@/lib/leadTraining";

type SendResult = { ok: boolean; text: string };

const chip = (on: boolean) => cn("min-h-11 rounded-full border px-3 text-sm font-semibold transition-colors",
  on ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:border-primary/60");

async function sendPack(group: LeadTrainingGroup, agent: LeadTrainingAgent): Promise<SendResult> {
  if (agent.view_paused) {
    const { error } = await looseSupabase.rpc("lead_view_pause_set", { p_user: agent.user_id, p_on: false });
    if (error) return { ok: false, text: `Couldn't unpause: ${error.message}` };
  }
  const { data, error } = await looseSupabase.rpc<{ items?: number }>("lead_pool_assign", {
    p_source: group.pool, p_filters: packFilters(group, agent), p_limit: group.pack_size,
    p_agent_user_id: agent.user_id, p_name: null, p_note: "Lead training",
  });
  if (error) return { ok: false, text: error.message.startsWith("No assignable leads remain") ? "No leads left that match these settings" : error.message };
  const items = typeof data?.items === "number" ? data.items : 0;
  return { ok: items > 0, text: items > 0 ? `Sent ${items.toLocaleString()} leads` : "Nothing was sent" };
}

function GroupSettings({ group, onSave, saving }: { group: LeadTrainingGroup; onSave: (next: LeadTrainingGroup) => void; saving: boolean }) {
  const set = (patch: Partial<LeadTrainingGroup>) => onSave({ ...group, ...patch });
  return <div className="space-y-3">
    <div role="group" aria-label={`${GROUP_LABEL[group.group_key]} lead pool`} className="flex flex-wrap gap-2">
      {(["dialer", "marketing"] as const).map(pool => <button key={pool} type="button" disabled={saving} aria-pressed={group.pool === pool}
        className={chip(group.pool === pool)} onClick={() => set({ pool })}>{pool === "dialer" ? "Dialer leads" : "Marketing leads"}</button>)}
    </div>
    <div role="group" aria-label={`${GROUP_LABEL[group.group_key]} pack size`} className="flex flex-wrap gap-2">
      {PACK_SIZES.map(size => <button key={size} type="button" disabled={saving} aria-pressed={group.pack_size === size}
        className={chip(group.pack_size === size)} onClick={() => set({ pack_size: size })}>{size} each</button>)}
    </div>
    <div role="group" aria-label={`${GROUP_LABEL[group.group_key]} lead tiers`} className="flex flex-wrap gap-2">
      {TIERS.map(tier => { const on = group.tiers.includes(tier); return <button key={tier} type="button" disabled={saving} aria-pressed={on}
        className={chip(on)} onClick={() => set({ tiers: on ? group.tiers.filter(t => t !== tier) : [...group.tiers, tier] })}>Tier {tier}</button>; })}
      <button type="button" disabled={saving} aria-pressed={group.use_states} className={chip(group.use_states)}
        onClick={() => set({ use_states: !group.use_states })}>{group.use_states ? "Their states only" : "Any state"}</button>
    </div>
  </div>;
}

export default function LeadTraining() {
  const { user } = useAuth();
  const cache = useQueryClient();
  const key = ["lead-training-board", user?.id];
  const [results, setResults] = useState<Record<string, SendResult>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const board = useQuery({
    queryKey: key,
    enabled: Boolean(user?.id),
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<LeadTrainingBoard>("lead_training_board");
      if (error) throw error;
      return data;
    },
  });
  const save = useMutation({
    mutationFn: async (g: LeadTrainingGroup) => {
      const { error } = await looseSupabase.rpc("lead_training_group_set", {
        p_group: g.group_key, p_pool: g.pool, p_pack_size: g.pack_size, p_tiers: g.tiers, p_use_states: g.use_states,
      });
      if (error) throw error;
    },
    onMutate: (g) => cache.setQueryData<LeadTrainingBoard | null>(key, b => b ? { ...b, groups: b.groups.map(x => x.group_key === g.group_key ? g : x) } : b),
    onSettled: () => cache.invalidateQueries({ queryKey: key }),
  });

  const send = async (group: LeadTrainingGroup, agents: LeadTrainingAgent[], tag: string) => {
    if (busy) return;
    setBusy(tag);
    try {
      for (const agent of agents) {
        setResults(r => ({ ...r, [agent.user_id]: { ok: true, text: "Sending…" } }));
        let result: SendResult;
        try { result = await sendPack(group, agent); } catch { result = { ok: false, text: "No answer from the server. Check My Leads before sending again." }; }
        setResults(r => ({ ...r, [agent.user_id]: result }));
      }
    } finally {
      setBusy(null);
      void cache.invalidateQueries({ queryKey: key });
      void cache.invalidateQueries({ queryKey: ["lead-bundles-recent"] });
    }
  };

  const data = board.data;
  return <div className="mx-auto w-full max-w-5xl space-y-5 px-4 py-6">
    <PageHeader title="Lead training" subtitle="Who checked in today and who needs leads. Agents check in from their Home." />
    <Button asChild variant="outline" className="min-h-11"><Link to="/dashboard/lead-manager">Back to Lead Manager</Link></Button>
    {board.isPending ? <p role="status">Loading today's check-ins…</p>
      : board.isError || !data ? <div className="space-y-2"><p role="alert">Today's check-ins didn't load.</p>
          <Button variant="outline" onClick={() => void board.refetch()}>Retry</Button></div>
      : <>
        {!data.agents.length && <p className="rounded-lg border bg-card p-4">Nobody has checked in yet today. Agents tap "I'm in lead training" on their Home.</p>}
        {save.isError && <p role="alert">The group settings didn't save. Try again.</p>}
        {(["licensed", "unlicensed"] as LeadTrainingGroupKey[]).map(groupKey => {
          const group = data.groups.find(g => g.group_key === groupKey);
          if (!group) return null;
          const members = data.agents.filter(a => a.group_key === groupKey);
          const recipients = groupRecipients(data.agents, groupKey);
          return <section key={groupKey} aria-labelledby={`group-${groupKey}`} className="space-y-4 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id={`group-${groupKey}`} className="text-lg font-semibold">{GROUP_LABEL[groupKey]} <span className="text-sm font-normal">· {members.length} checked in</span></h2>
              <Button className="min-h-11" disabled={!recipients.length || Boolean(busy)} onClick={() => void send(group, recipients, groupKey)}>
                {busy === groupKey ? "Sending…" : recipients.length ? `Send ${group.pack_size} each to ${recipients.length} who need leads` : "Nobody here needs leads"}
              </Button>
            </div>
            <GroupSettings group={group} saving={save.isPending} onSave={g => save.mutate(g)} />
            {members.length > 0 && <ul className="divide-y">{members.map(a => {
              const blocker = sendBlocker(a);
              const result = results[a.user_id];
              return <li key={a.user_id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <div className="min-w-0">
                  <p className="font-medium">{a.name} <span className="text-sm font-normal">· in at {clockLabel(a.checked_in_at)}</span></p>
                  <p className="text-sm">
                    {a.unworked.toLocaleString()} unworked of {a.live_leads.toLocaleString()} leads
                    {needsLeads(a) && <strong className="text-primary"> · needs leads</strong>}
                    {a.view_paused && " · leads paused (sending unpauses)"}
                    {" · "}{a.states.length ? a.states.join(", ") : "any state"}
                  </p>
                  {blocker && <p className="text-sm">{blocker}</p>}
                  {result && <p role="status" className={cn("text-sm font-semibold", result.ok ? "text-emerald-600 dark:text-emerald-400" : "text-primary")}>{result.text}</p>}
                </div>
                <Button variant="outline" className="min-h-11" disabled={Boolean(blocker) || Boolean(busy)}
                  onClick={() => void send(group, [a], a.user_id)} aria-label={`Send ${group.pack_size} leads to ${a.name}`}>
                  {busy === a.user_id ? "Sending…" : `Send ${group.pack_size}`}
                </Button>
              </li>;
            })}</ul>}
          </section>;
        })}
      </>}
  </div>;
}
