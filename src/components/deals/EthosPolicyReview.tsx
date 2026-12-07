import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { carrierPolicyStatus } from "@/lib/carrierPolicyStatus";
import { Button } from "@/components/ui/button";

interface Observation {
  bucket: string;
  raw: string | null;
  pre: string | null;
  last_seen: string;
  history: { id: string; day: string; bucket: string; raw: string | null; pre: string | null }[];
}
interface Review {
  state: "number_pending" | "awaiting_match" | "check_identity" | "matched";
  can_write: boolean;
  posted_status: string | null;
  policy_revision: string | null;
  last_import: string | null;
  observation: Observation | null;
  notes: { id: string; source: string; status: string; note: string | null; created_at: string }[];
}

const label = (bucket: string, raw: string | null, pre?: string | null) =>
  carrierPolicyStatus({ carrier: "Ethos", bucket, rawStatus: raw, preStatus: pre }).statusLabel;
const date = (value: string) => new Date(value.length === 10 ? value + "T12:00:00-07:00" : value)
  .toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "America/Phoenix" });
const reportedStatuses = ["Application started", "Submitted", "In review", "Underwriting", "Needs information", "Pending", "Approved", "Awaiting issue", "Awaiting initial premium", "Active", "Premium paying", "At risk", "Lapsed", "Cancelled", "Declined", "Not taken", "Withdrawn", "Postponed", "Other status"];
const field = "block w-full rounded-md border border-input bg-background px-2 py-2 text-sm";

export function EthosPolicyReview({ dealId }: { dealId: string }) {
  const { user } = useAuth();
  const client = useQueryClient();
  const key = ["posted-ethos-policy-review", user?.id, dealId];
  const query = useQuery({
    queryKey: key,
    enabled: Boolean(user?.id),
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("posted_ethos_policy_review", { p_deal_id: dealId });
      if (error) throw error;
      return data as unknown as Review | null;
    },
  });
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState("WhatsApp");
  const [status, setStatus] = useState("");
  const [note, setNote] = useState("");
  const [requestId, setRequestId] = useState("");
  const [revision, setRevision] = useState("");
  const save = useMutation({
    mutationFn: async () => {
      const { error } = await supabase.rpc("record_ethos_deal_review", {
        p_deal_id: dealId, p_request_id: requestId, p_policy_revision: revision,
        p_source: source, p_status: status.trim(), p_note: note.trim(),
      });
      if (error) throw error;
    },
    onSuccess: async () => {
      setEditing(false);
      setStatus("");
      setNote("");
      await client.invalidateQueries({ queryKey: key });
    },
  });
  const review = query.data;
  const observed = review?.observation;
  if (!user || (!query.isPending && !query.isError && !review)) return null;
  return (
    <section className="mt-3 space-y-2 rounded-lg border border-border bg-card p-3 text-sm" aria-label="Ethos policy review">
      <h4 className="font-semibold">Ethos policy status</h4>
      {query.isPending ? <p role="status">Checking the carrier record…</p> : query.isError ? (
        <p role="status">Carrier lookup unavailable. <button type="button" className="underline" onClick={() => void query.refetch()}>Retry</button></p>
      ) : review && <>
        <p>{observed ? <><strong>{label(observed.bucket, observed.raw, observed.pre)}</strong> · Last seen at Ethos {date(observed.last_seen)}</>
          : review.state === "number_pending" ? "Waiting for the policy number."
          : review.state === "check_identity" ? "Needs review. Confirm the insured and writing agent for this policy number."
          : "Awaiting a matching Ethos policy."}</p>
        {!observed && review.posted_status && <p className="text-xs">Original deal entry · {review.posted_status.replaceAll("_", " ")}</p>}
        {!observed && review.last_import && <p className="text-xs text-muted-foreground">Last carrier import {date(review.last_import)}</p>}
        {!!observed?.history.length && <details>
          <summary className="cursor-pointer">Carrier status history</summary>
          <ul className="mt-1 space-y-1">{observed.history.map((entry) => (
            <li key={entry.id}>{date(entry.day)} · {label(entry.bucket, entry.raw, entry.pre)}</li>
          ))}</ul>
        </details>}
        {review.notes.length > 0 && <div><h5 className="font-medium">Reported updates</h5>
          <ul className="space-y-2">{review.notes.map(entry => <li key={entry.id} className="break-words">
            <strong>{entry.status}</strong> · {entry.source} · {date(entry.created_at)}
            {entry.note && <p>{entry.note}</p>}
          </li>)}</ul></div>}
        {review.can_write && !editing && <Button type="button" variant="outline" onClick={() => {
          setRequestId(crypto.randomUUID()); setRevision(review.policy_revision ?? ""); save.reset(); setEditing(true);
        }}>Record a status update</Button>}
        {editing && <div className="space-y-2">
          <label className="block">Source<select className={field} value={source} disabled={save.isPending} onChange={event => setSource(event.target.value)}>
            {["WhatsApp", "Carrier portal", "Phone", "Other"].map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label className="block">Reported status<select className={field} value={status} disabled={save.isPending} onChange={event => setStatus(event.target.value)}>
            <option value="">Select a status</option>
            {reportedStatuses.map(value => <option key={value}>{value}</option>)}
          </select></label>
          <label className="block">Review note (optional)<textarea className={field} maxLength={1000} value={note} disabled={save.isPending} onChange={event => setNote(event.target.value)} /></label>
          {save.isError && <p role="alert">Could not confirm this update. Retry, or reopen the review if the policy number changed.</p>}
          <div className="flex gap-2"><Button type="button" disabled={!status.trim() || save.isPending} onClick={() => save.mutate()}>
            {save.isPending ? "Saving…" : "Save update"}</Button>
            <Button type="button" variant="ghost" disabled={save.isPending} onClick={() => setEditing(false)}>Cancel</Button></div>
        </div>}
      </>}
    </section>
  );
}
