import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { LeadRecordingPlayer } from "./LeadRecordingPlayer";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { looseSupabase } from "@/lib/looseSupabase";

type ReviewCase = {
  reason: string; key: string; date: string;
  details: { carrier?: string; channel?: string; call_id?: string; hand_recording_id?: string; match?: string; writer_matches?: boolean | null };
};
type Agent = {
  user_id: string; name: string; hand: number; dialer: number; leads: number; returns: number;
  since_return: number; graded: number; off_script: number; inventory: number; stale: number; new_agent: boolean;
  volume_flag: boolean; script_flag: boolean; conversion_flag: boolean; effort_flag: boolean;
  limited: boolean; limit_reason: string | null; roi_pct: number | null; period_start: string | null; cases: ReviewCase[];
};
type Report = { checked_at: string | null; rows: Agent[]; coverage: { calls: number; attributed: number; transcripts: number } };

function reasons(agent: Agent) {
  const flags: string[] = [];
  if (agent.limited) flags.push("New leads paused");
  if (agent.cases.some(c => c.reason !== "new_agent_sample")) flags.push("Unmatched sale evidence");
  if (agent.cases.some(c => c.reason === "new_agent_sample")) flags.push("New-agent call review");
  if (agent.roi_pct !== null && agent.roi_pct < 0) flags.push("Negative recorded ROI");
  if (agent.script_flag) flags.push("Script review");
  if (agent.effort_flag) flags.push("Unworked inventory");
  if (agent.conversion_flag) flags.push("Low conversion versus peers");
  if (agent.volume_flag) flags.push("High lead use since last return");
  return flags;
}

function AgentReview({ agent, refresh }: { agent: Agent; refresh: () => void }) {
  const [note, setNote] = useState("");
  const [month, setMonth] = useState("");
  const [spend, setSpend] = useState("");
  const [receipts, setReceipts] = useState("");
  const [evidence, setEvidence] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const flags = reasons(agent);
  async function save(action: () => PromiseLike<{ error: { message: string } | null }>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await action();
      if (result.error) throw new Error(result.error.message);
      refresh();
    } catch (e) { setError(e instanceof Error ? e.message : "Unable to save the review."); }
    finally { setBusy(false); }
  }
  return <details className="rounded-lg border border-border p-3">
    <summary className="cursor-pointer font-medium">{agent.name} {agent.new_agent && "· First 30 days"} {flags.length > 0 && "· " + flags.join(" · ")}</summary>
    <div className="mt-3 space-y-3 text-sm">
      <p>{agent.leads} distinct leads · {agent.hand} hand-opened · {agent.dialer} dialer leads · {agent.returns} converted leads</p>
      <p>{agent.since_return} mature contacts since the last return · {agent.stale} stale leads in current inventory · {agent.off_script} of {agent.graded} graded calls flagged</p>
      <p>{agent.roi_pct === null ? "Dollar ROI unknown. A reconciled cost and receipt total is required." : `Recorded lead ROI for ${agent.period_start?.slice(0, 7)}: ${agent.roi_pct}%`}</p>
      {agent.cases.map(c => <div key={c.reason + c.key} className="rounded border border-border p-2">
        <p>{c.reason === "new_agent_sample" ? (c.details.hand_recording_id ? "New-agent hand-call sample" : "New-agent transcript sample") : c.reason === "application_language" ? `Application language in a ${c.details.channel || "recorded"} call` : c.reason === "undisclosed_writer" ? `${c.details.carrier || "Carrier"} policy posted by another writer without a linked handoff` : `${c.details.carrier || "Carrier"} policy without a matching Galaxy post`} · {c.date.slice(0,10)}</p>
        <p className="text-muted-foreground">{c.details.call_id ? <Link className="underline" to={`/dashboard/recordings?view=team&call=${encodeURIComponent(c.details.call_id)}&at=${encodeURIComponent(c.date)}`}>Open recording and transcript</Link> : c.details.match}{c.details.writer_matches === false && " · A different writer appears on the carrier record"}</p>
        {c.details.hand_recording_id && <LeadRecordingPlayer recordingId={c.details.hand_recording_id} />}
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => save(() => looseSupabase.rpc("owner_review_lead_case", { p_user: agent.user_id, p_reason: c.reason, p_key: c.key }))}>Mark reviewed</Button>
      </div>)}
      <div className="flex flex-wrap items-end gap-2">
        {!agent.limited && <label>Review reason<Input value={note} maxLength={300} onChange={e=>setNote(e.target.value)} /></label>}
        <Button type="button" variant="outline" disabled={busy || (!agent.limited && note.trim().length<3)}
          onClick={() => save(() => looseSupabase.rpc("owner_set_lead_review", { p_user: agent.user_id, p_pause: !agent.limited, p_reason: note }))}>
          {agent.limited ? "Release lead limit" : "Pause new leads"}
        </Button>
      </div>
      {agent.limited && <p>{agent.limit_reason}</p>}
      <details><summary className="cursor-pointer">Record reconciled lead ROI</summary>
        <form className="mt-2 grid gap-2 sm:grid-cols-2" onSubmit={e => {
          e.preventDefault();
          void save(() => looseSupabase.rpc("owner_record_lead_economics", { p_user: agent.user_id, p_month: month+"-01", p_spend: Number(spend), p_net_receipts: Number(receipts), p_evidence: evidence }));
        }}>
          <label>Closed month<Input type="month" required value={month} onChange={e=>setMonth(e.target.value)} /></label>
          <label>Agency lead and dialer costs ($)<Input type="number" required min="0.01" step="0.01" value={spend} onChange={e=>setSpend(e.target.value)} /></label>
          <label>Agency receipts net of chargebacks and producer pay ($)<Input type="number" required step="0.01" value={receipts} onChange={e=>setReceipts(e.target.value)} /></label>
          <label>Reconciliation reference<Input required minLength={3} maxLength={300} value={evidence} onChange={e=>setEvidence(e.target.value)} /></label>
          <Button disabled={busy} type="submit" variant="outline">Save reconciled amounts</Button>
        </form></details>
      {error && <p role="alert">{error}</p>}
    </div>
  </details>;
}

export function LeadUseReview() {
  const cache = useQueryClient();
  const { user } = useAuth();
  const [showAll, setShowAll] = useState(false);
  const query = useQuery({ queryKey: ["owner-lead-use-review", user?.id], enabled: !!user, staleTime: 60_000, queryFn: async () => {
    const { data,error } = await looseSupabase.rpc<Report>("owner_lead_review");
    if (error && "code" in error && error.code === "42501") return null;
    if (error || !data || !Array.isArray(data.rows)) throw new Error(error?.message || "The review did not load.");
    return data;
  } });
  if (query.isPending || (!query.isError && !query.data)) return null;
  const rows = query.data?.rows ?? [];
  const visible = showAll ? rows : rows.filter(a=>reasons(a).length);
  return <Card><CardHeader><CardTitle>Lead use and unposted sales</CardTitle></CardHeader>
    <CardContent className="space-y-3">
      {query.isError ? <Button variant="outline" onClick={()=>query.refetch()}>Retry lead review</Button> : <>
        <p className="text-sm text-muted-foreground">{query.data?.checked_at ? `Last checked ${new Date(query.data.checked_at).toLocaleString()}.` : "Waiting for the first scan."} Each phone counts once per agent over 30 days, across hand-opened leads and attributed dialer attempts. A posted sale or a completed referral counts as a return.</p>
        <p className="text-sm text-muted-foreground">At 150 mature contacts without a return, review the agent. Fresh leads pause at 200 mature leads since monitoring or release when there are no returns or conversion is significantly below comparable agents. Each contact gets three days to convert. Transcript findings require review.</p>
        {query.data?.checked_at && query.data.coverage && <p className="text-sm text-muted-foreground">
          {query.data.coverage.attributed.toLocaleString()} of {query.data.coverage.calls.toLocaleString()} imported call records have an agent. {query.data.coverage.transcripts.toLocaleString()} have both an agent and a transcript of at least 60 words. Hand-dialed calls can be reviewed when agents record them in My Leads.
        </p>}
        <Button variant="outline" size="sm" onClick={()=>setShowAll(v=>!v)}>{showAll ? "Show flagged agents" : "Show all agents"}</Button>
        {!visible.length && query.data?.checked_at && <p>No agents match this view.</p>}
        {visible.map(a=><AgentReview key={a.user_id} agent={a} refresh={()=>{void cache.invalidateQueries({queryKey:["owner-lead-use-review"]});}} />)}
      </>}
    </CardContent>
  </Card>;
}
