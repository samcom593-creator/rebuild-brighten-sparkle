import { samePolicyClient } from "@/lib/policyIdentity";
import { ClientAge } from "@/components/ClientAge";
import { PolicyOrder, comparePolicies, type Order } from "@/components/leads/PolicyOrder";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { contactLinkProps, formatPhoneDisplay, phoneHref, smsHref, nationalDigits } from "@/lib/phone";

export function policyDateOrder(a: string | null, b: string | null, oldest: boolean) {
  const x = Date.parse(a ?? ""), y = Date.parse(b ?? "");
  if (!Number.isFinite(x)) return Number.isFinite(y) ? 1 : 0;
  if (!Number.isFinite(y)) return -1;
  return oldest ? x - y : y - x;
}

export function SoldOrder({ oldest, change }: { oldest: boolean; change: (v: boolean) => void }) {
  return <select aria-label="Sort by sale date" className="min-h-11 rounded-md border bg-background px-3 text-sm"
    value={oldest ? "old" : "new"} onChange={e => change(e.target.value === "old")}>
    <option value="new">Newest first · sold</option><option value="old">Oldest first · sold</option>
  </select>;
}

type Contact = { dob?: string | null; phone?: string | null; email?: string | null; name?: string; address?: string | null; noCall?: boolean; blocked?: boolean };

export function ContactLinks({ dob, phone, email, name, address, blocked, noCall }: Contact) {
  const call = !noCall && nationalDigits(phone) ? phoneHref(phone) : null;
  const sms = call && smsHref(phone);
  const mail = email && /^[^\s@?#]+@[^\s@?#]+\.[^\s@?#]+$/.test(email) ? email : null;
  return <div className="min-w-0 space-y-1 break-words rounded-lg border bg-muted/30 p-3 text-sm">
    {name && <p className="font-semibold">{name}</p>}
    {dob && <ClientAge dob={dob} />}
    {call ? <div className="flex flex-wrap items-center gap-x-4">
      <a className="py-2 font-semibold underline" href={call} {...contactLinkProps(call)}>Call {formatPhoneDisplay(phone)}</a>
      {sms && <a className="py-2 underline" href={sms} {...contactLinkProps(sms)}>Text</a>}
    </div> : <p>{noCall ? "Do not call" : "Phone unavailable"}</p>}
    {mail && !blocked ? <a className="block break-all py-2 underline" href={'mailto:' + mail}>{mail}</a>
      : <p>{blocked ? "Do not email" : "Email unavailable"}</p>}
    {address && <p>{address}</p>}
  </div>;
}

// Read only on expansion, using the signed-in viewer's row permissions.
export async function carrierContact(key: string): Promise<Contact> {
  const split = key.indexOf(":");
  if (split < 1) throw new Error("Invalid policy reference");
  const carrier = key.slice(0, split);
  const { data: row, error } = await supabase.from("carrier_book_policies")
    .select("site_deal_id,site_match,policy_number,agent_id,client_name")
    .eq("carrier", carrier).eq("policy_key", key.slice(split + 1)).maybeSingle();
  if (error || !row) throw new Error("Policy unavailable");
  const contact: Contact = {};
  if (row.site_deal_id && row.site_match === "policy_number" && row.policy_number) {
    const { data, error } = await supabase.from("deals")
      .select("client_first_name,client_last_name,client_phone,client_dob,pipeline_client_id,policy_number,issuer:carriers!deals_carrier_id_fkey(name)")
      .eq("id", row.site_deal_id).maybeSingle();
    if (error) throw error;
    if (data && (carrier !== "Ethos" || (data.issuer?.name === carrier &&
        samePolicyClient(row.client_name,data.client_first_name,data.client_last_name))) && data.policy_number?.trim().toUpperCase() === row.policy_number.trim().toUpperCase()) {
      contact.name = [data.client_first_name, data.client_last_name].filter(Boolean).join(" ");
      contact.dob = data.client_dob;
      contact.phone = data.client_phone;
      if (data.pipeline_client_id) {
        const client = await supabase.from("agentlink_clients").select("phone,email,do_not_email,do_not_call,street_address,city,state,zip_code")
          .eq("insuracloud_pipeline_client_id", data.pipeline_client_id).maybeSingle();
        if (client.data) {
          contact.phone ||= client.data.phone;
          contact.email = client.data.email;
          contact.address = [client.data.street_address,client.data.city,client.data.state,client.data.zip_code].filter(Boolean).join(", ");
          if (client.data.do_not_call) contact.noCall = true;
          contact.blocked = Boolean(client.data.do_not_email);
        }
      }
    }
  }
  if (carrier === "Ethos" && row.agent_id && row.policy_number) {
    const { data } = await supabase.from("ethos_book_policies")
      .select("client_phone,client_email,client_address,client_first_name,client_last_name")
      .eq("owner_agent_id", row.agent_id).eq("policy_number", row.policy_number).maybeSingle();
    if (data && samePolicyClient(row.client_name,data.client_first_name,data.client_last_name)) {
      contact.phone ||= data.client_phone;
      contact.email ||= data.client_email;
      contact.address ||= data.client_address;
      contact.name ||= [data.client_first_name, data.client_last_name].filter(Boolean).join(" ");
    }
  }
  const { data: history, error: historyError } = await supabase.rpc("book_client_details", {
    p_rows: [{ row_key: key, origin: "carrier_book", carrier, policy_number: row.policy_number,
      client_name: contact.name || row.client_name }],
  });
  if (historyError || !Array.isArray(history)) throw new Error("Unable to verify book status");
  const prior = history.find(h => h.row_key === key);
  if (prior?.do_not_call || ["do_not_call", "bad_number", "not_interested", "resold"].includes(prior?.flip_status ?? "")) {
    contact.noCall = true;
    contact.blocked = true;
  }
  return contact;
}

export function CarrierContactDetail({ policyKey }: { policyKey: string }) {
  const { user } = useAuth();
  const query = useQuery({ queryKey: ["policy-contact", user?.id, policyKey], enabled: !!user?.id,
    queryFn: () => carrierContact(policyKey), gcTime: 0, retry: false });
  if (query.isError) return <button type="button" className="underline" onClick={() => void query.refetch()}>Contact lookup failed. Retry</button>;
  return query.data ? <ContactLinks {...query.data} /> : <p role="status">Loading contact…</p>;
}

export function PolicyContact({ policyKey, children }: { policyKey: string; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" aria-label={(open ? "Hide" : "Show") + " client contact for " + policyKey} className="block min-h-11 w-full break-words text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
      {children}
      <span className="block py-1 text-sm font-medium text-primary underline">{open ? "Hide contact" : "Client contact"}</span>
    </button>
    {open && <CarrierContactDetail policyKey={policyKey} />}
  </>;
}

const actions = [
  { label: "Save coverage", statuses: ["GRACE_PERIOD", "LAPSE_PENDING", "LATE_OFFER_PERIOD"], note: "Check the deadline and amount due with Ethos before discussing payment." },
  { label: "Initial premium failed", statuses: ["UNISSUED_INITIAL_PREMIUM_FAILED", "NOT_TAKEN_INITIAL_PREMIUM_FAILED"], note: "Confirm why the first draft failed. Check retry options. If cost was the issue, compare a lower benefit." },
  { label: "Reinstate or reapply", statuses: ["LAPSED"], note: "Check for newer coverage and reinstatement rights before quoting a new policy." },
  { label: "Coverage review", statuses: ["PREMIUM_PAYING"], note: "Ask what changed. Discuss extra coverage only for a gap, or a lower premium if affordability is a concern." },
];

export function RecoveryList() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [order, setOrder] = useState<Order>("");
  const [term, setTerm] = useState("");
  const [filter, setFilter] = useState(-1);
  const query = useQuery({
    queryKey: ["ethos-policy-review-list", user?.id], enabled: open && !!user?.id,
    queryFn: async () => {
      const { data, error } = await supabase.from("carrier_book_policies")
        .select("carrier,policy_key,policy_number,client_name,agent_name,product,monthly_premium,sold_on,status_raw,last_seen_on,face_amount")
        .eq("carrier", "Ethos").in("status_raw", actions.flatMap(a => a.statuses))
        .order("sold_on", { ascending: false, nullsFirst: false });
      if (error) throw error;
      return data.map(p => ({ ...p, rank: actions.findIndex(a => a.statuses.includes(p.status_raw ?? "")) }));
    },
  });
  const rows = (query.data ?? []).filter(p => p.rank >= 0 && (filter < 0 || p.rank === filter) &&
    ([p.agent_name, p.client_name, p.policy_number].some(v => v?.toLowerCase().includes(term.trim().toLowerCase())) || !term.trim()))
    .sort((a, b) => order === "premium" ? comparePolicies(order, a.monthly_premium, b.monthly_premium) : order ? comparePolicies(order, a.sold_on, b.sold_on) : a.rank - b.rank || policyDateOrder(a.sold_on, b.sold_on, false));
  return <details className="rounded-xl border p-4" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">Ethos · Recovery and coverage reviews</summary>
    {open && <div className="mt-3 space-y-3 text-sm">
      <p>Payment deadlines first, then failed drafts, lapses and active policies. Choose a sort to reorder the entire filtered list by monthly premium or sale date.</p>
      <div className="flex flex-wrap gap-2">
        {["All priorities", ...actions.map(a => a.label)].map((label, i) =>
          <button key={label} type="button" aria-pressed={filter === i - 1} onClick={() => setFilter(i - 1)}
            className="min-h-10 rounded-full border px-3 aria-pressed:bg-primary aria-pressed:text-primary-foreground">{label}</button>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <input className="min-h-11 min-w-0 flex-auto rounded-md border bg-background px-3" aria-label="Search Ethos policies"
          placeholder="Agent, client or policy number" value={term} onChange={event => setTerm(event.target.value)} />
        <PolicyOrder order={order} change={setOrder} />
      </div>
      {query.isError ? <button onClick={() => void query.refetch()}>Lookup failed. Retry</button>
        : query.isPending ? <p role="status">Loading policies…</p> : !rows.length ? <p>No matching policies.</p>
        : <ul className="max-h-[60vh] divide-y overflow-y-auto">{rows.map(p => {
          const key = p.carrier + ":" + p.policy_key;
          return <li key={key} className="py-2">
            <PolicyContact policyKey={key}>
              <span className="block font-semibold">{p.rank + 1} · {actions[p.rank].label} · {p.client_name}</span>
              <span className="block">{p.agent_name} · {p.policy_number} · Sold {p.sold_on ?? "date unknown"}</span>
              <span className="block">{p.product}{p.face_amount != null && " · $" + Number(p.face_amount).toLocaleString("en-US")}{p.monthly_premium != null && " · $" + Number(p.monthly_premium).toFixed(2) + "/mo"}</span>
              <span className="block text-xs text-muted-foreground">{p.status_raw?.replaceAll("_", " ")} · Last seen {p.last_seen_on ?? "unknown"}</span>
              <span className="mt-1 block">{actions[p.rank].note}</span>
            </PolicyContact>
          </li>;
        })}</ul>}
    </div>}
  </details>;
}
