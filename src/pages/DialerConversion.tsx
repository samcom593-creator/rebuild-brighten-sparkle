import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { CallAudioPlayer } from "@/components/calls/CallAudioPlayer";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { drills, drillPath } from "@/lib/recordingPractice";
import { toSeconds } from "@/lib/callAudio";
import "@/styles/galaxy-dialer-analytics.css";

interface Producer {
  avg_sale_seconds: number | null; timed_sales: number; agent: string; seat: string; mine: boolean; dials: number; talks: number; sales: number;
  topic: string | null; examples: number; sample_call: string | null; stamp: string | null; practice: string | null;
}
const statuses: Record<string, string> = {
  created: "Started", live: "In progress", ending: "Finishing", evaluating: "Scoring", complete: "Completed", failed: "Retry needed",
};

export default function DialerConversion() {
  const { user, isAdmin } = useAuth();
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ["dialer-conversion", user?.id], enabled: !!user, refetchInterval: 60_000, gcTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<Producer[]>("galaxy_conversion_dashboard");
      if (error) throw error;
      return data ?? [];
    },
  });
  const rows = q.data?.filter(r => r.agent.toLowerCase().includes(search.trim().toLowerCase()));
  return <main className="gda">
    <header className="gda__bar"><h1 className="gda__title">Producer <span>conversion</span></h1>
      {isAdmin && <Link className="gda__back" to="/dashboard/retention">Policy retention</Link>}
      <Link className="gda__back" to="/dashboard/dialer">Return to dialing →</Link></header>
    <section className="gda__card">
      <div className="gda__filters"><h2>Last 7 days · Phoenix</h2>
        {(q.data?.length ?? 0) > 1 && <input className="gda__who" type="search" placeholder="Find a producer" aria-label="Find a producer" value={search} onChange={e => setSearch(e.target.value)} />}</div>
      {q.isPending && <p role="status">Loading producer activity…</p>}
      {q.isError && <button onClick={() => void q.refetch()}>Activity unavailable · Retry</button>}
      {rows?.length === 0 && <p>{search ? "No matching producer." : "No dialer seats in view."}</p>}
      {rows?.map(r => {
        const drill = drills.find(d => d.id === r.topic);
        const active = open === r.seat;
        return <article key={r.seat} className="conversion-row">
          <div><strong>{r.agent}</strong><small>{r.dials} dials · {r.talks} calls of 60s+ · {r.sales} marked sold</small><small>{r.dials ? (100 * r.sales / r.dials).toFixed(1) + "%" : "—"} dial-to-sale</small>
          <small>{r.avg_sale_seconds == null ? "—" : (r.avg_sale_seconds / 60).toFixed(1) + " min"} avg sold-call talk time · {r.timed_sales} timed</small></div>
          <div><small>Potential leak</small><strong>{drill?.label ?? "Insufficient evidence"}</strong>
            {drill && <small>Mentioned in {r.examples} declined {r.examples === 1 ? "call" : "calls"}</small>}</div>
          <div><small>Next action</small><p>{drill?.action ?? (r.dials ? "Review your latest conversation." : "Start a dialing session.")}</p></div>
          <div><small>Focused practice</small><strong>{drill ? statuses[r.practice ?? ""] ?? "Not started" : "No drill assigned"}</strong>
            {r.sample_call && <button aria-expanded={active} onClick={() => setOpen(active ? null : r.seat)}>{active ? "Close example" : "Hear example"}</button>}
            {r.examples >= 2 && <details><summary>Repeated objection · coaching</summary>
              <Link to="/dashboard/training/library?tab=objections">Review objection handling</Link>
              <video controls playsInline preload="none" className="w-full" aria-label="Script Mastery: first seconds to close" src="/media/agent-training/2026-12-02/script-mastery.mp4"><track kind="captions" srcLang="en" label="English" src="/captions/galaxy-script-mastery.en.vtt" /></video>
              <small>Script Mastery · 2:38</small></details>}
            {r.mine && <Link to={drill ? drillPath(drill.id) : r.dials ? "/dashboard/recordings" : "/dashboard/dialer"}>{drill ? "Practice objection" : r.dials ? "Open recordings" : "Start dialing"}</Link>}</div>
          {active && r.sample_call && <div className="conversion-audio"><CallAudioPlayer callId={r.sample_call} moments={r.stamp && toSeconds(r.stamp) !== null ? [{ t: r.stamp, label: drill?.label ?? "Call moment" }] : []} /></div>}
        </article>;
      })}
    </section>
  </main>;
}
