import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { formatPhoneDisplay } from "@/lib/phone";
import { useAuth } from "@/hooks/useAuth";

const labels = { policy: "Policy service", application: "Application help", coverage: "Coverage review" };
const reasons: Record<string, string> = {
  policy_details: "Policy details or documents", beneficiary: "Beneficiary question", payment: "Payment or lapse concern",
  claim: "Claim help", finish_application: "Help finishing an application", mortgage: "Mortgage protection",
  family: "Spouse or family protection", permanent: "Permanent life insurance", other: "Other coverage question",
};
const outcomes = {
  open: "Open", waiting_client: "Waiting on client", waiting_carrier: "Waiting on carrier",
  resolved: "Service resolved", paid_active: "Carrier confirmed paid and active", closed: "Closed",
};
type Case = {
  id: string; intent: keyof typeof labels; first_name: string | null; email: string | null;
  phone: string | null; state: string | null; reason: string | null; status: keyof typeof outcomes; evidence: string | null; due_at: string;
  booking: { scheduled_at: string; canceled_at: string | null; no_show: boolean } | null;
};
type Deal = {
  id: string; client_first_name: string; client_last_name: string; policy_status_standard: string;
  posted_at: string; carrier: string | null;
};
type Worklist = { ok: boolean; cases: Case[]; deals: Deal[]; outcomes: Partial<Record<keyof typeof outcomes, number>> };

async function callService<T extends { ok: boolean }>(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke<T>("client-service", { body });
  if (error || !data?.ok) throw new Error("The client service request could not be verified.");
  return data;
}

function localInput(iso: string) {
  const time = new Date(iso);
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

export default function ClientServiceWorklist() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [editing, setEditing] = useState<string>();
  const queryKey = ["client-service-worklist", user?.id];
  const queue = useQuery({ queryKey, enabled: Boolean(user?.id), queryFn: () => callService<Worklist>({ action: "list" }) });
  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => callService<{ ok: boolean }>(body),
    onSuccess: () => { setEditing(undefined); void queryClient.invalidateQueries({ queryKey }); },
  });

  function save(event: FormEvent<HTMLFormElement>, item: Case) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const due = new Date(String(data.get("due_at") ?? ""));
    if (Number.isNaN(due.getTime())) return;
    mutation.mutate({ action: "update", id: item.id, status: data.get("status"), evidence: data.get("evidence"), due_at: due.toISOString() });
  }

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 pb-24 pt-6">
      <Link className="text-sm text-muted-foreground underline" to="/dashboard/agent-pipeline">Back to My Pipeline</Link>
      <h1 className="text-3xl font-semibold">Client service and application recovery</h1>
      {queue.isPending && <p role="status">Loading your worklist…</p>}
      {queue.isError && <p role="alert">The worklist could not be loaded.</p>}
      {mutation.isError && <p role="alert">The change could not be saved. Try again.</p>}
      {queue.data && <>
        <p className="text-sm text-muted-foreground">
          Last 90 days · {queue.data.outcomes.paid_active ?? 0} carrier-confirmed paid and active · {queue.data.outcomes.resolved ?? 0} service cases resolved
        </p>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Open cases</h2>
          {!queue.data.cases.length && <p className="text-sm text-muted-foreground">No open cases are assigned to you.</p>}
          {queue.data.cases.map((item) => (
            <article key={item.id} className="space-y-2 rounded-lg border border-border p-4">
              <h3 className="font-semibold">{item.first_name || labels[item.intent]}</h3>
              <p className="text-sm text-muted-foreground">{labels[item.intent]} · {outcomes[item.status]} · Due {new Date(item.due_at).toLocaleString()}</p>
              {item.reason && reasons[item.reason] && <p className="text-sm font-medium">{reasons[item.reason]}</p>}
              <p className="text-sm">{[item.state, item.email, item.phone && formatPhoneDisplay(item.phone)].filter(Boolean).join(" · ")}</p>
              {item.booking && <p className="text-sm">{item.booking.canceled_at ? "Canceled" : item.booking.no_show ? "No-show" : "Booked"} · {new Date(item.booking.scheduled_at).toLocaleString()}</p>}
              {item.evidence && <p className="text-sm">{item.evidence}</p>}
              {editing === item.id ?
                <form onSubmit={(event) => save(event, item)} className="grid gap-3">
                  <label className="grid gap-1 text-sm">Outcome
                    <select name="status" defaultValue={item.status} className="h-10 rounded-md border border-input bg-background px-2">
                      {Object.entries(outcomes).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                    </select>
                  </label>
                  <label className="grid gap-1 text-sm">Evidence and next action<Input name="evidence" required minLength={4} maxLength={500} defaultValue={item.evidence ?? ""} /></label>
                  <label className="grid gap-1 text-sm">Next action due<Input name="due_at" type="datetime-local" required defaultValue={localInput(item.due_at)} /></label>
                  <div className="flex gap-2">
                    <Button type="submit" disabled={mutation.isPending}>Save outcome</Button>
                    <Button type="button" variant="outline" onClick={() => setEditing(undefined)}>Cancel edit</Button>
                  </div>
                </form>
                : <Button type="button" variant="outline" onClick={() => setEditing(item.id)}>Update case</Button>}
            </article>
          ))}
        </section>
        <section className="space-y-3">
          <h2 className="text-xl font-semibold">Verify with the carrier</h2>
          <p className="text-sm text-muted-foreground">These are website deal labels. Confirm the carrier status before contacting the client.</p>
          {!queue.data.deals.length && <p className="text-sm text-muted-foreground">No unreviewed deals qualify for this list.</p>}
          {queue.data.deals.map((deal) => (
            <article key={deal.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
              <div>
                <h3 className="font-semibold">{deal.client_first_name} {deal.client_last_name}</h3>
                <p className="text-sm text-muted-foreground">{[deal.carrier, deal.policy_status_standard, new Date(deal.posted_at).toLocaleDateString()].filter(Boolean).join(" · ")}</p>
              </div>
              <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => mutation.mutate({ action: "claim", id: deal.id })}>Open verification case</Button>
            </article>
          ))}
        </section>
      </>}
    </main>
  );
}
