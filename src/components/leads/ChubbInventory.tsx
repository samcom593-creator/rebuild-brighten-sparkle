import { PolicyMentor } from "./PolicyMentor";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ListFilter } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { supabase } from "@/integrations/supabase/client";

import { formatPhoneDisplay } from "@/lib/phone";
import { stateLabel } from "@/lib/leadStates";
import { LeadPagination } from "./LeadWorklistControls";

const pageSize = 25;
const currency = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const money = (value: number | null) =>
  value == null ? "—" : currency.format(value);
const scopes = {
  active: "Active",
  pending: "Pending",
  declined: "Declined",
  retention: "At risk or lapsed",
  at_risk: "At risk",
  lapsed: "Lapsed",
  all: "All policies",
} as const;
type Scope = keyof typeof scopes;

function Pages({
  page,
  count,
  change,
}: {
  page: number;
  count: number;
  change: (page: number) => void;
}) {
  if (!count) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm">
      <span className="tabular-nums text-muted-foreground">
        {page * pageSize + 1}–{Math.min((page + 1) * pageSize, count)} of{" "}
        {count.toLocaleString()}
      </span>
      <div className="flex gap-2">
        <Button
          size="sm"
          variant="outline"
          disabled={!page}
          onClick={() => change(page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={(page + 1) * pageSize >= count}
          onClick={() => change(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}



function RecordFields({ record }: { record: Record<string, unknown> }) {
  return <dl className="grid gap-2 p-2 sm:grid-cols-2">
    {Object.entries(record).filter(([, value]) => value != null && value !== "").map(([key, value]) => (
      <div key={key}><dt className="text-xs capitalize text-muted-foreground">{key.replaceAll("_", " ")}</dt>
        <dd className="whitespace-pre-wrap break-words">{typeof value === "object" ? JSON.stringify(value, null, 2) : String(value)}</dd></div>
    ))}
  </dl>;
}

function OwnerRecord({ userId, contactId, policyKey, carrier = "Chubb" }: { userId: string; contactId?: string; policyKey?: string; carrier?: string }) {
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: ["chubb-owner-record", userId, carrier, contactId, policyKey],
    enabled: open,
    queryFn: async () => {
      const groups: { label: string; rows: Record<string, unknown>[] }[] = [];
      if (contactId) {
        const contact = await supabase.from("client_leads").select("*").eq("id", contactId).single();
        if (contact.error) throw contact.error;
        return [{ label: "Imported contact and worklist activity", rows: [contact.data] }];
      }
      const policy = await supabase.from("carrier_book_policies").select("*").eq("carrier", carrier).eq("policy_key", policyKey!).single();
      if (policy.error) throw policy.error;
      const row = policy.data;
      groups.push({ label: "Carrier policy", rows: [row] });
      const history = await supabase.from("carrier_book_status_events").select("id,observed_on,from_raw,to_raw,from_bucket,to_bucket,created_at").eq("carrier", carrier).eq("policy_key", row.policy_key).order("observed_on", { ascending: false });
      if (history.error) throw history.error;
      groups.push({ label: "Recorded status history", rows: history.data });
      if (row.policy_number) {
        const [snapshot, adjustments] = await Promise.all([
          carrier !== "Chubb" ? Promise.resolve({ data: [], error: null }) : supabase.from("chubb_live_policies").select("snapshot_on,pulled_at,status,eff_date,product,writing_agent").eq("policy_number", row.policy_number).order("snapshot_on", { ascending: false }),
          supabase.from("carrier_book_chargebacks").select("ref_id,amount,original_amount,chargeback_on,reason,status,source,last_seen_on").eq("carrier", carrier).eq("policy_number", row.policy_number),
        ]);
        if (snapshot.error || adjustments.error) throw snapshot.error || adjustments.error;
        if (snapshot.data.length) groups.push({ label: "Carrier snapshots", rows: snapshot.data });
        groups.push({ label: "Recorded carrier chargebacks", rows: adjustments.data });
      }
      if (row.site_match === "policy_number" && row.site_deal_id) {
        const deal = await supabase.from("deals").select("*").eq("id", row.site_deal_id).is("duplicate_of_deal_id", null).maybeSingle();
        if (deal.error) throw deal.error;
        if (deal.data) groups.push({ label: "Galaxy deal matched by policy number", rows: [deal.data] });
      }
      return groups;
    },
  });
  return <details className="mt-2" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer text-xs font-medium text-primary">Full record</summary>
    {open && <div className="mt-2 min-w-64 rounded-md border p-2">
      {query.isError ? <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Retry full record</Button>
        : !query.data ? <span role="status">Loading record…</span>
        : query.data.map(group => <section key={group.label}><strong>{group.label}</strong>
          {group.rows.length ? group.rows.map(record => <RecordFields key={String(record.id ?? record.policy_key ?? record.ref_id ?? record.snapshot_on)} record={record} />) : <p>No entries on record.</p>}
        </section>)}
    </div>}
  </details>;
}

function ContactList({ userId, owner, source }: { userId: string; owner: boolean; source: string }) {
  const [page, setPage] = useState(0);
  const inventory = useQuery({
    queryKey: ["lead-manager-inventory", userId, source, page],
    enabled: Boolean(userId),
    queryFn: async () => {
      const start = page * pageSize;
      let request = supabase.from("client_leads")
        .select("id,first_name,last_name,phone_digits,email,city,state,lead_type,status,policy_face_amount,policy_annual_premium", { count: "exact" });
      if (source) request = request.eq("lead_type", source);
      const { data, count, error } = await request.order("last_name").order("id")
        .range(start, start + pageSize - 1);
      if (error) throw error;
      return { rows: data, count: count ?? 0 };
    },
  });
  const data = inventory.data;

  return (
    <div className="space-y-3 p-4">
      {data && <p className="text-sm tabular-nums text-muted-foreground">{data.count.toLocaleString()} leads</p>}
        {inventory.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Couldn’t load the lead inventory.</p>
            <Button type="button" variant="outline" onClick={() => void inventory.refetch()}>Retry</Button>
          </div>
        ) : !data ? (
          <p role="status" className="text-sm text-muted-foreground">Loading contacts…</p>
        ) : data.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No contacts found on this page.</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-border/60">
            <table className="w-full text-left text-sm" aria-label="Lead inventory">
              <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground"><tr>
                {["Name", "Lead type", "Lead status", "Phone", "Email", "Location", "Annual premium", "Face amount"].map(label => <th key={label} scope="col" className="px-3 py-2">{label}</th>)}
              </tr></thead>
              <tbody>{data.rows.map(row => (
                <tr key={row.id} className="border-t border-border/40 hover:bg-muted/30">
                  <td className="px-3 py-2 font-medium">{[row.first_name, row.last_name].filter(Boolean).join(" ") || "Name unavailable"}{owner && <OwnerRecord userId={userId} contactId={row.id} />}</td>
                  <td className="px-3 py-2">{row.lead_type || "Unspecified"}</td>
                  <td className="px-3 py-2">{row.status || "—"}</td>
                  <td className="whitespace-nowrap px-3 py-2 tabular-nums">{row.phone_digits ? formatPhoneDisplay(row.phone_digits) : "—"}</td>
                  <td className="px-3 py-2">{row.email || "—"}</td>
                  <td className="px-3 py-2">{[row.city, row.state && stateLabel(row.state.trim().toUpperCase())].filter(Boolean).join(", ") || "—"}</td>
                  <td className="px-3 py-2">{money(row.policy_annual_premium)}</td>
                  <td className="px-3 py-2">{money(row.policy_face_amount)}</td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        )}
        {data ? <LeadPagination page={page} pageSize={pageSize} total={data.count} onPageChange={setPage} label="Lead inventory" /> : null}
    </div>
  );
}

export function PolicyList({ userId, carrier, activeOnly = false }: { userId: string; carrier?: string; activeOnly?: boolean }) {
  const [name, setName] = useState("");
  const [scope, setScope] = useState<Scope>(activeOnly ? "active" : "all");
  const [page, setPage] = useState(0);
  const query = useQuery({
    queryKey: ["owner-carrier-policies", userId, carrier, scope, page, name],
    queryFn: async () => {
      let request = supabase
        .from("carrier_book_policies")
        .select(
          "carrier,insured_age,insured_age_on,policy_key,client_name,policy_number,product,agent_name,status_raw,status_bucket,status_changed_on,lost_on,close_reason,last_seen_on,monthly_premium,annual_premium,face_amount,site_deal_id,site_match",
          { count: "exact" },
        );
      if (carrier) request = request.eq("carrier", carrier);
      if (name.trim()) request = request.ilike("client_name", "%" + name.trim().replace(/[\\%_]/g, "\\$&") + "%");
      if (scope === "retention")
        request = request.in("status_bucket", ["at_risk", "lapsed"]);
      else if (scope !== "all") request = request.eq("status_bucket", scope);
      const { data, count, error } = await request
        .order("status_changed_on", { ascending: false, nullsFirst: false })
        .order("last_seen_on", { ascending: false })
        .order("carrier").order("policy_key")
        .range(page * pageSize, (page + 1) * pageSize - 1);
      if (error) throw error;
      const ids = data.flatMap(row => row.site_match === "policy_number" && row.site_deal_id ? [row.site_deal_id] : []);
      const matches = ids.length ? await supabase.from("deals")
        .select("id,monthly_premium,annual_premium,face_amount,posted_at")
        .in("id", ids).is("duplicate_of_deal_id", null) : { data: [], error: null };
      if (matches.error) throw matches.error;
      const deals = new Map(matches.data.map(deal => [deal.id, deal] as const));
      const rows = data.map(row => ({ ...row, deal: row.site_match === "policy_number" && row.site_deal_id ? deals.get(row.site_deal_id) : undefined }));
      return { rows, count: count ?? 0 };
    },
  });
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
        <label className="flex items-center gap-2 text-sm">
          {activeOnly ? "Find client" : "Policy status"}
          {activeOnly ? <input className="rounded-md border bg-background px-3 py-2" value={name} onChange={e=>{setName(e.target.value);setPage(0);}} placeholder="Client name" /> : (
          <select
            className="rounded-md border bg-background p-2"
            value={scope}
            onChange={(e) => {
              setScope(e.target.value as Scope);
              setPage(0);
            }}
          >
            {Object.entries(scopes).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>)}
        </label>
        {query.data && (
          <span className="text-sm tabular-nums text-muted-foreground">
            {query.data.count.toLocaleString()} policies
          </span>
        )}
      </div>
      {query.isError ? (
        <Button variant="outline" onClick={() => void query.refetch()}>
          Retry carrier records
        </Button>
      ) : !query.data ? (
        <p className="p-4" role="status">
          Loading carrier records…
        </p>
      ) : !query.data.rows.length ? (
        <p className="p-4 text-sm">No policies match these filters.</p>
      ) : activeOnly ? (
        <ul className="divide-y">
          {query.data.rows.map(row => <li key={JSON.stringify([row.carrier,row.policy_key])} className="space-y-3 px-4 py-4 sm:px-5">
            <div className="flex flex-wrap justify-between gap-2">
              <div><h2 className="font-semibold">{row.client_name || "Insured name unavailable"}</h2>
                <p className="text-sm text-muted-foreground">{[row.carrier,row.product,row.policy_number && "•••• " + row.policy_number.slice(-4)].filter(Boolean).join(" · ")}</p></div>
              <div className="text-sm"><strong>In force</strong><p className="text-xs text-muted-foreground">Observed {row.last_seen_on}</p></div>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              {[
                ["Monthly premium", money(row.monthly_premium ?? row.deal?.monthly_premium ?? null),row.monthly_premium == null && row.deal?.monthly_premium != null ? "Galaxy" : ""],
                ["Face amount",money(row.face_amount ?? row.deal?.face_amount ?? null),row.face_amount == null && row.deal?.face_amount != null ? "Galaxy" : ""],
                ["Posted AP",money(row.deal?.posted_at ? row.deal.annual_premium : null),""],
                ["Writing agent",row.agent_name || "—",""],
              ].map(([label,value,source])=><div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd>{value}{source && <small> · {source}</small>}</dd></div>)}
            </dl>
            <PolicyMentor age={row.insured_age} monthly={row.monthly_premium ?? row.deal?.monthly_premium} />
            <OwnerRecord userId={userId} policyKey={row.policy_key} carrier={row.carrier} />
          </li>)}
        </ul>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <caption className="px-4 py-2 text-left text-xs text-muted-foreground">Carrier status as of last observation. Galaxy amounts come from a matching policy number. A dash means unavailable.</caption>
            <thead className="border-y bg-muted/50 text-xs text-muted-foreground"><tr>
              {["Client / policy", "Carrier status", "Writing agent", "Monthly premium", "Carrier annual premium", "Posted AP", "Face amount", "Carrier last seen"].map(label => <th key={label} scope="col" className="px-4 py-2">{label}</th>)}
            </tr></thead>
            <tbody className="divide-y">{query.data.rows.map(row => (
              <tr key={JSON.stringify([row.carrier,row.policy_key])} className="align-top hover:bg-muted/30">
                <td className="px-4 py-3 font-medium">{row.client_name || "Name unavailable"}<div className="text-xs text-muted-foreground">{row.product} {row.policy_number && " · " + row.policy_number.slice(-4)}</div><span className="block text-xs text-muted-foreground">{row.carrier}</span><OwnerRecord userId={userId} policyKey={row.policy_key} carrier={row.carrier} />{row.status_bucket === "active" && <PolicyMentor age={row.insured_age} monthly={row.monthly_premium ?? row.deal?.monthly_premium} />}</td>
                <td className="px-4 py-3"><strong className="capitalize">{row.status_bucket.replaceAll("_", " ")}</strong><div>{row.status_raw}</div><small>{[row.close_reason, row.status_changed_on, row.lost_on && "Loss " + row.lost_on].filter(Boolean).join(" · ")}</small></td>
                <td className="px-4 py-3">{row.agent_name || "—"}</td>
                <td className="px-4 py-3 tabular-nums">{money(row.monthly_premium ?? row.deal?.monthly_premium ?? null)}<small className="block">{row.monthly_premium != null ? "Carrier" : row.deal && "Galaxy"}</small></td>
                <td className="px-4 py-3 tabular-nums">{money(row.annual_premium)}</td>
                <td className="px-4 py-3 tabular-nums">{money(row.deal?.posted_at ? row.deal.annual_premium : null)}<small className="block">{row.deal?.posted_at?.slice(0,10)}</small></td>
                <td className="px-4 py-3 tabular-nums">{money(row.face_amount ?? row.deal?.face_amount ?? null)}<small className="block">{row.face_amount != null ? "Carrier" : row.deal && "Galaxy"}</small></td>
                <td className="px-4 py-3">{row.last_seen_on}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      {query.data && (
        <Pages page={page} count={query.data.count} change={setPage} />
      )}
    </>
  );
}

export function ChubbInventory() {
  const { user, isAdmin } = useAuth();
  const { allowed, isChecking, isError } = useSamPrivateAccess();
  const [source, setSource] = useState("");
  const [book, setBook] = useState<"Chubb" | "Ethos" | null>(null);
  if (!user || !isAdmin) return null;
  const effectiveSource = allowed ? source : "CHUBB leads";
  const visibleBook = allowed ? book : null;
  return (
    <section className="overflow-hidden rounded-xl border bg-card" aria-label="Lead inventory">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
        <h2 className="flex items-center gap-2 text-lg font-semibold"><ListFilter className="size-5" aria-hidden />Lead inventory</h2>
        <div className="flex flex-wrap items-center gap-3">
          {allowed && !visibleBook && <label className="flex items-center gap-2 text-sm">Lead type
            <input list="inventory-lead-types" aria-label="Lead type" placeholder="All lead types" className="rounded-md border bg-background px-3 py-2"
              value={source} onChange={event => { setSource(event.target.value); }} />
            <datalist id="inventory-lead-types">{["CHUBB leads", "Final Expense", "Veteran", "A+ BENEFICIARY", "B/C REMAINING", "Imported policy inventory"].map(type => <option key={type} value={type} />)}</datalist>
          </label>}
          {allowed && <div role="group" aria-label="Inventory view" className="flex flex-wrap gap-1">
            <Button size="sm" variant={visibleBook ? "outline" : "default"} aria-pressed={!visibleBook} onClick={() => setBook(null)}>Contacts</Button>
            {(["Chubb", "Ethos"] as const).map(name => <Button key={name} size="sm" variant={visibleBook === name ? "default" : "outline"} aria-pressed={visibleBook === name} onClick={() => setBook(name)}>{name} policies</Button>)}
          </div>}
        </div>
      </div>
      {isError && (
        <p className="px-4 pt-3 text-sm" role="alert">
          Owner access to carrier policies could not be verified.
        </p>
      )}
      {isChecking ? (
        <p className="p-4" role="status">
          Checking access…
        </p>
      ) : visibleBook ? (
        <PolicyList key={user.id + visibleBook} userId={user.id} carrier={visibleBook} />
      ) : (
        <ContactList key={JSON.stringify([user.id, effectiveSource])} userId={user.id} owner={allowed} source={effectiveSource} />
      )}
    </section>
  );
}
