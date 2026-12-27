import { LicensedCallbackQueue, compareCallbacks, type Callback } from "@/components/dashboard/LicensedCallbackQueue";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { looseSupabase } from "@/lib/looseSupabase";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { Button } from "@/components/ui/button";

type Item = { callback_source: string | null; callback_url: string | null; callback_verified: boolean; callback_appointment_at: string | null; id: string; kind: "pos" | "recruit"; subject: string; detail: string | null; phone: string | null; carrier: string | null; happened_at: string; transcript_count: number; evidence_checked_at: string | null };
function licensedCallbacks(items: Item[]): Callback[] {
  return items.flatMap(item => item.callback_source && item.callback_url ? [{
    id: item.id, person: item.subject, detail: item.detail, source: item.callback_source, source_url: item.callback_url,
    phone: item.phone, reported_at: item.happened_at, registry_verified: item.callback_verified, appointment_at: item.callback_appointment_at,
  }] : []).sort(compareCallbacks);
}
function usePriority() {
  const { allowed, userId } = useSamPrivateAccess();
  return useQuery({ queryKey: ["owner-priority", userId], enabled: allowed, refetchInterval: 20000, gcTime: 0,
    queryFn: async () => {
      const rows = new Map<string, Item>();
      const pageSize = 500;
      for (let start = 0; ; start += pageSize) {
        const base = "id,kind,subject,detail,phone,carrier,happened_at,transcript_count,evidence_checked_at";
        const page = (columns: string) => looseSupabase.from<Item>("owner_priority_items").select(columns)
          .is("resolved_at", null).order("happened_at", { ascending: false }).order("id", { ascending: true }).range(start, start + pageSize - 1);
        let { data, error } = await page(`${base},callback_source,callback_url,callback_verified,callback_appointment_at`);
        // Frontend and database deployments complete independently. Keep the existing reviews usable during cutover.
        if (error && ["42703", "PGRST204"].includes((error as Error & { code?: string }).code ?? "")) {
          ({ data, error } = await page(base));
        }
        if (error) throw error;
        for (const item of data ?? []) rows.set(item.id, item);
        if (!data || data.length < pageSize) return [...rows.values()];
      }
    } });
}
export function PriorityBanner() {
  const { allowed } = useSamPrivateAccess();
  const items = usePriority();
  if (!allowed || (!items.data?.length && !items.error)) return null;
  const callbacks = licensedCallbacks(items.data ?? []);
  const first = callbacks[0];
  // Sticks just under the fixed header (at top-0 it slid behind it and showed half a link), keeps the link's 44px
  // target with the words centred in it instead of an empty band under them, and leaves the chrome's 8px below it
  // on every page, so no page's first card touches it.
  return <div role="alert" className="sticky top-[calc(3.75rem+env(safe-area-inset-top,0px))] z-40 mb-2 flex flex-wrap items-center justify-between gap-x-3 rounded-md border border-red-400 bg-red-950 px-4 pt-1.5 text-white sm:py-1 lg:top-[60px]">
    <strong>{items.error ? "Priority inbox needs a connection" : first ? `${callbacks.length} licensed ${callbacks.length === 1 ? "callback" : "callbacks"} · ${first.person}` : `${items.data!.length} open priority reviews`}</strong>
    <Link className="inline-flex min-h-11 items-center font-semibold underline" to="/dashboard/priority">{first ? "Open licensed callbacks" : "Review and take action"}</Link>
  </div>;
}
function Review({ item }: { item: Item }) {
  const cache = useQueryClient();
  const [expanded, setExpanded] = useState(false);
  const [note, setNote] = useState("");
  const [outcome, setOutcome] = useState("follow_up_assigned");
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState("");
  const calls = useQuery({ queryKey: ["owner-pos-transcripts", item.id], enabled: expanded && item.kind === "pos", gcTime: 0, refetchInterval: 30000,
    queryFn: async () => {
      const { error, data } = await looseSupabase.rpc<{source: string; call_at: string; transcript: string}[]>("owner_pos_transcripts", { p_id: item.id });
      if (error) throw error;
      return data ?? [];
    } });
  async function save() {
    setPending(true); setFailure("");
    try {
      const result = await looseSupabase.rpc("owner_priority_resolve", { p_id: item.id, p_outcome: outcome, p_note: note.trim() });
      if (result.error) throw result.error;
      await cache.invalidateQueries({ queryKey: ["owner-priority"] });
    } catch { setFailure("Couldn’t save this action. Your note is still here."); }
    finally { setPending(false); }
  }
  return <article className="space-y-3 rounded-lg border border-red-400/40 bg-card p-4">
    <div><strong>{item.subject}</strong>{item.carrier && <span> · {item.carrier}</span>}</div>
    <p className="whitespace-pre-wrap break-words">{item.detail}</p>
    <p className="text-sm text-muted-foreground">{new Date(item.happened_at).toLocaleString()} {item.phone && ` · ${item.phone}`}</p>
    {item.kind === "pos" && <p className="text-sm">{item.transcript_count ? `${item.transcript_count} verified transcript(s)` : item.evidence_checked_at ? "Waiting for a matching sale transcript" : "Checking for the sale transcript"}</p>}
    <Button variant="outline" onClick={() => setExpanded(!expanded)} aria-expanded={expanded}>{expanded ? "Close details" : item.kind === "pos" ? "Review sale and transcripts" : "Review handoff"}</Button>
    {expanded && <div className="space-y-3">
      {item.kind === "pos" && <section aria-label="Sale transcripts">{calls.isPending ? "Checking call records…" : calls.isError ? <button onClick={() => void calls.refetch()}>Transcript lookup failed. Retry</button> : calls.data?.length ? calls.data.map(call => <details key={call.source + call.call_at}><summary>{call.source} · {new Date(call.call_at).toLocaleString()}</summary><p className="max-h-72 overflow-auto whitespace-pre-wrap">{call.transcript}</p></details>) : "Awaiting a verified sale transcript. Galaxy will check again."}</section>}
      <label className="block">Action taken<select className="ml-2 rounded border bg-background p-1" value={outcome} onChange={e => setOutcome(e.target.value)}>
        <option value="follow_up_assigned">Assigned follow-up</option><option value="review_completed">Completed review</option><option value="contacted">Made contact</option></select></label>
      <label className="block">What did you do?<textarea className="mt-1 w-full rounded border bg-background p-2" value={note} maxLength={1500} onChange={e => setNote(e.target.value)} /></label>
      <Button disabled={pending || note.trim().length < 4} onClick={() => void save()}>Save action and clear flag</Button>
      {failure && <p role="alert">{failure}</p>}
    </div>}
  </article>;
}
export default function OwnerPriority() {
  const items = usePriority();
  return <main className="mx-auto max-w-4xl space-y-6 p-4"><h1 className="text-3xl font-bold">Priority inbox</h1>
    {items.isPending ? <p>Loading open reviews…</p> : items.isError ? <Button onClick={() => void items.refetch()}>Retry loading reviews</Button> :
      <><LicensedCallbackQueue callbacks={licensedCallbacks(items.data)} />{(["pos","recruit"] as const).map(kind => <section key={kind} className="space-y-3"><h2 className="text-xl font-bold">{kind === "pos" ? "POS leads · non-Ethos deals" : "Recruiting handoffs"}</h2>
        {items.data.some(item => item.kind === kind && !item.callback_source) ? items.data.filter(item => item.kind === kind && !item.callback_source).map(item => <Review key={item.id} item={item} />) : <p>No open reviews.</p>}
      </section>)}</>}</main>;
}
