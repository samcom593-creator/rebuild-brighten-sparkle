import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/ui/page-header";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";
import { contactLinkProps, formatPhoneDisplay, phoneHref } from "@/lib/phone";
import { ledgerDealKeys } from "@/lib/commissionLedger";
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
  phone: string | null; book_invitation?: boolean; preferred_callback?: string | null; state: string | null; reason: string | null; status: keyof typeof outcomes;
  source: "callback" | "calendly" | "deal";
  deal_id: string | null; evidence: string | null; evidence_at: string | null; due_at: string;
  booking: { scheduled_at: string; canceled_at: string | null; no_show: boolean } | null;
};
type Deal = {
  id: string; client_first_name: string; client_last_name: string; policy_status_standard: string;
  posted_at: string; carrier: string | null;
};
type OversightDeal = Deal & { agent_name: string | null; has_owner: boolean; has_case: boolean; case_status: keyof typeof outcomes | null; due_at: string | null };
type Worklist = { ok: boolean; cases: Case[]; deals: Deal[];
  oversight?: { total: number; deals: OversightDeal[] } | null; outcomes: Partial<Record<keyof typeof outcomes, number>> };

async function callService<T extends { ok: boolean }>(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke<T>("client-service", { body });
  if (error || !data?.ok) throw new Error("The client service request could not be verified.");
  return data;
}

async function loadWorklist() {
  const worklist = await callService<Worklist>({ action: "list" });
  const dealIds = worklist.cases.flatMap((item) => item.deal_id ? [item.deal_id] : []);
  const dealLinks: Record<string, string> = {};
  if (dealIds.length) {
    const { data, error } = await supabase.from("deals").select("id,source,external_deal_id").in("id", dealIds);
    if (!error) {
      for (const deal of data ?? []) {
        const [nativeId, importedKey] = ledgerDealKeys({
          deal_id: deal.id, deal_source: deal.source, external_deal_id: deal.external_deal_id,
        });
        dealLinks[deal.id] = importedKey ?? nativeId;
      }
    }
  }
  return { ...worklist, dealLinks };
}

function localInput(iso: string) {
  const time = new Date(iso);
  return new Date(time.getTime() - time.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const filters = { all: "All open", policy: "Policy reviews", book: "Book callbacks", due: "Due now", booked: "Upcoming bookings", verify: "Verify with carrier", team: "Overdue through me" } as const;
type Filter = keyof typeof filters;

function upcoming(item: Case, now: number) {
  return Boolean(item.booking && !item.booking.canceled_at && !item.booking.no_show && Date.parse(item.booking.scheduled_at) >= now);
}

function dueNow(item: Case, now: number) {
  return Date.parse(item.due_at) <= now && !upcoming(item, now);
}

// Notes the one-tap buttons write. They record a call to the client, so they never count as the carrier check.
const callNotes = {
  no_answer: "Called, no answer.",
  reached: "Reached the client by phone.",
  fixed_deal: "Client fixed it on the call. Waiting on the carrier to confirm.",
  fixed: "Handled on the call.",
} as const;
const CALL_NOTES: ReadonlySet<string> = new Set(Object.values(callNotes));

function needsCarrier(item: Case) {
  return item.source === "deal" && (!item.evidence_at || CALL_NOTES.has(item.evidence ?? ""));
}

// One tap after a call (Sam, 2026-12-23: 118 cases were opened and none was ever touched because every
// update needed a typed note and a date). A deal case is never called fixed here: the carrier confirms that.
type QuickOutcome = "reached" | "no_answer" | "fixed";
const DAY_MS = 86_400_000;
function quickOutcome(item: Pick<Case, "status" | "source">, kind: QuickOutcome, now = Date.now()) {
  const due = (days: number) => new Date(now + days * DAY_MS).toISOString();
  if (kind === "no_answer") return { status: item.status, evidence: callNotes.no_answer, due_at: due(1) };
  if (kind === "reached") return { status: "waiting_client" as const, evidence: callNotes.reached, due_at: due(2) };
  return item.source === "deal"
    ? { status: "waiting_carrier" as const, evidence: callNotes.fixed_deal, due_at: due(3) }
    : { status: "resolved" as const, evidence: callNotes.fixed, due_at: due(0) };
}

function compareCases(left: Case, right: Case, now: number) {
  return Number(dueNow(right, now)) - Number(dueNow(left, now)) || Date.parse(left.due_at) - Date.parse(right.due_at);
}

export default function ClientServiceWorklist() {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [editing, setEditing] = useState<string>();
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<Filter>(params.get("intent") === "book" ? "book" : params.get("intent") === "policy" ? "policy" : "all");
  const queryKey = ["client-service-worklist", user?.id];
  const queue = useQuery({ queryKey, enabled: Boolean(user?.id), queryFn: loadWorklist });
  const mutation = useMutation({
    mutationFn: (body: Record<string, unknown>) => callService<{ ok: boolean }>(body),
    onSuccess: (_receipt, variables) => {
      if (variables.action === "claim" && typeof variables.id === "string") setFilter("all");
      setEditing(undefined);
      void queryClient.invalidateQueries({ queryKey });
    },
  });

  function save(event: FormEvent<HTMLFormElement>, item: Case) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const due = new Date(String(data.get("due_at") ?? ""));
    if (Number.isNaN(due.getTime())) return;
    mutation.mutate({ action: "update", id: item.id, status: data.get("status"), evidence: data.get("evidence"), due_at: due.toISOString() });
  }

  const now = Date.now();
  const cases = queue.data?.cases ?? [];
  const deals = queue.data?.deals ?? [];
  const oversight = queue.data?.oversight;
  const counts = {
    all: cases.length,
    book: cases.filter((item) => item.book_invitation).length,
    policy: cases.filter((item) => item.intent === "policy").length,
    due: cases.filter((item) => dueNow(item, now)).length,
    booked: cases.filter((item) => upcoming(item, now)).length,
    verify: cases.filter(needsCarrier).length + deals.length,
    team: oversight?.total ?? 0,
  };
  const visibleCases = cases.filter((item) => {
    if (filter === "book") return item.book_invitation;
    if (filter === "policy") return item.intent === "policy";
    if (filter === "due") return dueNow(item, now);
    if (filter === "booked") return upcoming(item, now);
    if (filter === "verify") return needsCarrier(item);
    return true;
  }).sort((left, right) => compareCases(left, right, now));
  const showUnopened = filter === "all" || filter === "verify";

  return (
    <main className="mx-auto max-w-4xl space-y-6 px-4 pb-24 pt-6">
      <PageHeader title="Client service and application recovery" tone="good" accent="emerald"
        primaryAction={<Button type="button" variant="outline" disabled={queue.isFetching} onClick={() => void queue.refetch()}>
          {queue.isFetching ? "Refreshing…" : "Refresh cases"}
        </Button>}
        secondaryActions={<Button asChild variant="outline"><Link to="/dashboard/agent-pipeline">Back to My Pipeline</Link></Button>}
      />
      {queue.isPending && <p role="status">Loading your worklist…</p>}
      {queue.isError && <p role="alert">The worklist could not be loaded.</p>}
      {mutation.isError && <p role="alert">The change could not be saved. Try again.</p>}
      {queue.data && <>
        <p className="text-sm text-muted-foreground">
          Last 90 days · {queue.data.outcomes.paid_active ?? 0} carrier-confirmed paid and active · {queue.data.outcomes.resolved ?? 0} service cases resolved
        </p>
        <div role="group" className="galaxy-card flex flex-wrap gap-2 border p-3" aria-label="Filter recovery cases">
          {Object.entries(filters).filter(([id]) => id !== "team" || oversight).map(([id, label]) => (
            <Button key={id} type="button" variant={filter === id ? "default" : "outline"} aria-pressed={filter === id}
              onClick={() => { setEditing(undefined); setFilter(id as Filter); }}>
              {label} <span aria-hidden>·</span> {counts[id as Filter]}
            </Button>
          ))}
        </div>
        {filter === "team" && oversight && <section className="space-y-3" aria-labelledby="overdue-through-me">
          <h2 id="overdue-through-me" className="text-xl font-semibold">Overdue through me</h2>
          <p className="text-sm text-muted-foreground">Other producers’ deals you submitted or were listed as manager on. The writing producer handles the carrier check and client follow-up.</p>
          {oversight.total > oversight.deals.length && <p className="text-sm">Showing the first {oversight.deals.length} of {oversight.total}, ordered by priority.</p>}
          {!oversight.total && <p className="text-sm text-muted-foreground">No overdue deals match this view.</p>}
          {oversight.deals.map((deal) => (
            <article key={deal.id} className="space-y-1 rounded-lg border border-border p-4">
              <h3 className="font-semibold">{deal.client_first_name} {deal.client_last_name}</h3>
              <p className="text-sm text-muted-foreground">{[deal.carrier, deal.policy_status_standard, deal.has_owner ? deal.agent_name ?? "Producer assigned" : "Needs assignment"].filter(Boolean).join(" · ")}</p>
              <p className="text-sm">{deal.has_case ? (deal.case_status === "waiting_client" ? "Check the pending client follow-up" : deal.case_status === "waiting_carrier" ? "Check for the carrier’s response" : "Verify the carrier status and deadline") : "Open a carrier verification case"}</p>
              <p className="text-sm text-muted-foreground">{deal.due_at ? `Due ${new Date(deal.due_at).toLocaleString()}` : `Posted ${new Date(deal.posted_at).toLocaleDateString()}`}</p>
            </article>
          ))}
        </section>}
        {filter !== "team" && <section className="space-y-3">
          <h2 className="text-xl font-semibold">{filter === "all" ? "Open cases" : filters[filter]}</h2>
          {!visibleCases.length && <p className="text-sm text-muted-foreground">No open cases match this view.</p>}
          {visibleCases.map((item) => (
            <article key={item.id} className="space-y-2 rounded-lg border border-border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold">{item.first_name || labels[item.intent]}</h3>
                {dueNow(item, now) && <span className="rounded-md bg-destructive/10 px-2 py-1 text-xs font-medium text-destructive">Due now</span>}
              </div>
              <p className="text-sm text-muted-foreground">{labels[item.intent]} · {outcomes[item.status]} · Due {new Date(item.due_at).toLocaleString()}</p>
              {needsCarrier(item) && <p className="text-sm font-medium">Confirm the status and deadline with the carrier before client follow-up.</p>}
              {item.reason && reasons[item.reason] && <p className="text-sm font-medium">{reasons[item.reason]}</p>}
              <p className="text-sm">{[item.state, item.email].filter(Boolean).join(" · ")}</p>
              {item.phone && phoneHref(item.phone) && <a className="inline-flex min-h-10 items-center underline" href={phoneHref(item.phone)!} {...contactLinkProps(phoneHref(item.phone))}>Call {formatPhoneDisplay(item.phone)}</a>}
              {item.preferred_callback && <p className="text-sm">Preferred time · {item.preferred_callback} (client’s local time)</p>}
              {item.booking && <p className="text-sm">{item.booking.canceled_at ? "Canceled" : item.booking.no_show ? "No-show" : "Booked"} · {new Date(item.booking.scheduled_at).toLocaleString()}</p>}
              {item.evidence && <p className="text-sm"><span className="font-medium">Latest case note</span> · {item.evidence}</p>}
              {item.deal_id && queue.data.dealLinks[item.deal_id] && <Link
                to={`/dashboard/production?deal=${encodeURIComponent(queue.data.dealLinks[item.deal_id])}`}
                className="inline-flex min-h-9 items-center text-sm underline underline-offset-4">Open posted deal</Link>}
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
                : <div className="flex flex-wrap gap-2" role="group" aria-label={`After the call: ${item.first_name || labels[item.intent]}`}>
                  {(["reached", "no_answer", "fixed"] as const).map((kind) => (
                    <Button key={kind} type="button" variant={kind === "reached" ? "default" : "outline"} className="h-11" disabled={mutation.isPending}
                      onClick={() => mutation.mutate({ action: "update", id: item.id, ...quickOutcome(item, kind) })}>
                      {kind === "reached" ? "Reached" : kind === "no_answer" ? "No answer" : "Fixed"}
                    </Button>
                  ))}
                  <Button type="button" variant="outline" className="h-11" onClick={() => setEditing(item.id)}>
                    {needsCarrier(item) ? "Record carrier check" : "Update case"}
                  </Button>
                </div>}
            </article>
          ))}
        </section>}
        {showUnopened && <section className="space-y-3">
          <h2 className="text-xl font-semibold">Deals awaiting a case</h2>
          <p className="text-sm text-muted-foreground">These are website deal labels. Confirm the carrier status before contacting the client.</p>
          {!deals.length && <p className="text-sm text-muted-foreground">No unreviewed deals qualify for this list.</p>}
          {deals.map((deal) => (
            <article key={deal.id} className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-4">
              <div>
                <h3 className="font-semibold">{deal.client_first_name} {deal.client_last_name}</h3>
                <p className="text-sm text-muted-foreground">{[deal.carrier, deal.policy_status_standard, new Date(deal.posted_at).toLocaleDateString()].filter(Boolean).join(" · ")}</p>
              </div>
              <Button type="button" variant="outline" disabled={mutation.isPending} onClick={() => mutation.mutate({ action: "claim", id: deal.id })}>Open verification case</Button>
            </article>
          ))}
        </section>}
      </>}
    </main>
  );
}
