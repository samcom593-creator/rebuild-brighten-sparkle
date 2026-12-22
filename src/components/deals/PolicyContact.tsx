import { samePolicyClient } from "@/lib/policyIdentity";
import { PolicyOrder, comparePolicies, type Order } from "@/components/leads/PolicyOrder";
import { ClientAge } from "@/components/ClientAge";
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

export function mailingAddress(street?: unknown, city?: unknown, state?: unknown, zip?: unknown) {
  const clean = (v: unknown) => typeof v === "string" && !/^(unknown|n\/a|none|null|[-*]+)$/i.test(v.trim()) && !v.includes("*") ? v.trim() : "";
  const line = clean(street);
  if (!line) return null;
  return [line, clean(city), [clean(state), clean(zip)].filter(Boolean).join(" ")].filter(Boolean).join(", ");
}

type Contact = { dob?: string | null; seller?: string | null; writer?: string | null; source?: string; locality?: string; phone?: string | null; email?: string | null; name?: string; address?: string | null; noCall?: boolean; blocked?: boolean };

export function ContactLinks({ phone, email, name, address, blocked, noCall, seller, writer, source, locality, dob }: Contact) {
  const call = !noCall && nationalDigits(phone) ? phoneHref(phone) : null;
  const sms = call && smsHref(phone);
  const mail = email && !email.includes("*") && /^[^\s@?#]+@[^\s@?#]+\.[^\s@?#]+$/.test(email) ? email : null;
  return <div className="min-w-0 space-y-1 break-words rounded-lg border bg-muted/30 p-3 text-sm">
    {name && <p className="font-semibold">{name}</p>}
    {dob && <ClientAge dob={dob} />}
    {call ? <div className="flex flex-wrap items-center gap-x-4">
      <a className="py-2 font-semibold underline" href={call} {...contactLinkProps(call)}>Call {formatPhoneDisplay(phone)}</a>
      {sms && <a className="py-2 underline" href={sms} {...contactLinkProps(sms)}>Text</a>}
    </div> : <p>{noCall ? "Do not call" : "Phone unavailable"}</p>}
    {mail && !blocked ? <a className="block break-all py-2 underline" href={'mailto:' + mail}>{mail}</a>
      : <p>{blocked ? "Do not email" : "Email unavailable"}</p>}
    <div className="border-t pt-2">
      <p className="text-xs text-muted-foreground">Client address{source && address ? " · " + source : ""}</p>
      <p className="break-words">{address || [locality, "Street address unavailable"].filter(Boolean).join(" · ")}</p>
    </div>
    <div className="grid gap-2 border-t pt-2 sm:grid-cols-2">
      <div><p className="text-xs text-muted-foreground">Sold by</p><p className="font-semibold">{seller || "Unconfirmed"}</p></div>
      {writer && <div><p className="text-xs text-muted-foreground">Writing agent</p><p>{writer}</p></div>}
    </div>
  </div>;
}

type Sale = { client_phone: string | null; client_first_name: string | null; client_last_name: string | null; client_dob: string | null };

async function leadAddress(sale: Sale) {
  const digits = nationalDigits(sale.client_phone);
  const name = (v: string | null) => v?.trim().toLowerCase();
  if (!digits || !name(sale.client_first_name) || !name(sale.client_last_name)) return null;
  const { data, error } = await supabase.from("client_leads")
    .select("first_name,last_name,dob,street_address,city,state,zip")
    .in("phone_digits", [digits, "1" + digits]).limit(21);
  if (error || !data || data.length > 20) return null;
  const matches = new Set(data.filter(l => name(l.first_name) === name(sale.client_first_name)
    && name(l.last_name) === name(sale.client_last_name) && (!l.dob || !sale.client_dob || l.dob === sale.client_dob))
    .map(l => mailingAddress(l.street_address, l.city, l.state, l.zip)).filter(Boolean));
  return matches.size === 1 ? [...matches][0] : null;
}

async function saleContact(dealId: string, policy: string | null, contact: Contact, ethosName?: string | null) {
  // The writer FK is newer than the generated schema. Both joins use the viewer's permissions.
  const fields: string = "client_first_name,client_last_name,client_phone,client_dob,pipeline_client_id,policy_number,issuer:carriers!deals_carrier_id_fkey(name),seller:agents!deals_agent_id_fkey(display_name),writer:agents!deals_contract_writer_agent_id_fkey(display_name)";
  type Agent = { display_name: string | null } | null;
  const { data, error } = await supabase.from("deals")
    .select(fields).eq("id", dealId).maybeSingle<Sale & { issuer: {name:string} | null; pipeline_client_id: number | null; policy_number: string | null; seller: Agent; writer: Agent }>();
  if (error) throw error;
  if (!data || (policy && data.policy_number?.trim().toUpperCase() !== policy.trim().toUpperCase())) return;
  if (ethosName !== undefined && (data.issuer?.name !== "Ethos" ||
    !samePolicyClient(ethosName, data.client_first_name, data.client_last_name))) return;
  contact.seller = data.seller?.display_name;
  contact.writer ||= data.writer?.display_name;
  contact.name = [data.client_first_name, data.client_last_name].filter(Boolean).join(" ");
  contact.phone = data.client_phone;
  contact.dob = data.client_dob;
  if (data.pipeline_client_id) {
    const { data: client } = await supabase.from("agentlink_clients")
      .select("phone,email,do_not_email,do_not_call,street_address,city,state,zip_code")
      .eq("insuracloud_pipeline_client_id", data.pipeline_client_id).maybeSingle();
    if (client) {
      contact.phone ||= client.phone;
      contact.email = client.email;
      contact.noCall = Boolean(client.do_not_call);
      contact.blocked = Boolean(client.do_not_email);
      contact.address = mailingAddress(client.street_address, client.city, client.state, client.zip_code);
      contact.source = "AgentLink";
    }
  }
  if (!contact.address) {
    contact.address = await leadAddress(data);
    contact.source = "Matched lead";
  }
}

// Read only on expansion, using the signed-in viewer's row permissions.
export async function carrierContact(key: string): Promise<Contact> {
  if (key.startsWith("posted:")) {
    const contact: Contact = {};
    await saleContact(key.slice(7), null, contact);
    return contact;
  }
  const split = key.indexOf(":");
  if (split < 1) throw new Error("Invalid policy reference");
  const carrier = key.slice(0, split);
  const { data: row, error } = await supabase.from("carrier_book_policies")
    .select("site_deal_id,site_match,policy_number,agent_id,client_name,agent_name")
    .eq("carrier", carrier).eq("policy_key", key.slice(split + 1)).maybeSingle();
  if (error || !row) throw new Error("Policy unavailable");
  const contact: Contact = { writer: row.agent_name };
  if (row.site_deal_id && row.site_match === "policy_number" && row.policy_number) {
    await saleContact(row.site_deal_id, row.policy_number, contact, carrier === "Ethos" ? row.client_name ?? null : undefined);
  }
  if (["Chubb", "Combined"].includes(carrier) && row.policy_number) {
    const { data } = await supabase.rpc("combined_service_policy_detail", { p_policy_number: row.policy_number });
    if (data && typeof data === "object" && !Array.isArray(data)) {
      const addr = mailingAddress(data["Client address"]);
      if (addr) {
        contact.address = addr;
        contact.source = String(data["Address source"] || "Combined");
      }
      if (typeof data["Client email (Galaxy)"] === "string") contact.email ||= data["Client email (Galaxy)"];
    }
  }
  if (carrier === "Ethos" && row.agent_id && row.policy_number) {
    const { data } = await supabase.from("ethos_book_policies")
      .select("client_phone,client_email,client_address,client_dob,client_first_name,client_last_name")
      .eq("owner_agent_id", row.agent_id).eq("policy_number", row.policy_number).maybeSingle();
    if (data && samePolicyClient(row.client_name,data.client_first_name,data.client_last_name)) {
      contact.phone ||= data.client_phone;
      contact.email ||= data.client_email;
      contact.dob ||= data.client_dob;
      if (mailingAddress(data.client_address)) {
        contact.address = data.client_address;
        contact.source = "Ethos";
      }
      contact.name ||= [data.client_first_name, data.client_last_name].filter(Boolean).join(" ");
    }
  }
  const { data: history, error: historyError } = await supabase.rpc("book_client_details", {
    p_rows: [{ row_key: key, origin: "carrier_book", carrier, policy_number: row.policy_number,
      client_name: contact.name || row.client_name }],
  });
  if (historyError || !Array.isArray(history)) throw new Error("Unable to verify book status");
  const prior = history.find(h => h.row_key === key);
  contact.dob ||= prior?.dob;
  contact.locality = [prior?.city, prior?.state].filter(Boolean).join(", ");
  if (prior?.do_not_call || ["do_not_call", "bad_number", "not_interested", "resold"].includes(prior?.flip_status ?? "")) {
    contact.noCall = true;
    contact.blocked = true;
  }
  return contact;
}

export function CarrierContactDetail({ policyKey, restrictContact }: { policyKey: string; restrictContact?: boolean }) {
  const { user } = useAuth();
  const query = useQuery({ queryKey: ["policy-contact", user?.id, policyKey], enabled: !!user?.id,
    queryFn: () => carrierContact(policyKey), gcTime: 0, retry: false });
  if (query.isError) return <button type="button" className="underline" onClick={() => void query.refetch()}>Contact lookup failed. Retry</button>;
  return query.data ? <ContactLinks {...query.data} noCall={restrictContact || query.data.noCall} blocked={restrictContact || query.data.blocked} /> : <p role="status">Loading contact…</p>;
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
        .select("carrier,policy_key,policy_number,client_name,agent_name,product,monthly_premium,sold_on,status_raw,last_seen_on,face_amount,site_deal_id,site_match")
        .eq("carrier", "Ethos").in("status_raw", actions.flatMap(a => a.statuses))
        .order("sold_on", { ascending: false, nullsFirst: false });
      if (error) throw error;
      const ids = [...new Set(data.flatMap(p => p.site_match === "policy_number" && p.site_deal_id ? [p.site_deal_id] : []))];
      const sellers = new Map<string, { policy: string | null; name: string | null; first:string|null; last:string|null }>();
      for (let i = 0; i < ids.length; i += 80) {
        const sales = await supabase.from("deals").select("id,policy_number,client_first_name,client_last_name,issuer:carriers!deals_carrier_id_fkey(name),seller:agents!deals_agent_id_fkey(display_name)").in("id", ids.slice(i, i + 80));
        for (const sale of sales.data ?? []) if (sale.issuer?.name === "Ethos") sellers.set(sale.id, { first:sale.client_first_name,last:sale.client_last_name,policy: sale.policy_number, name: sale.seller?.display_name ?? null });
      }
      return data.map(p => ({ ...p, seller: p.site_match === "policy_number" && p.site_deal_id && p.policy_number &&
        sellers.get(p.site_deal_id)?.policy === p.policy_number && samePolicyClient(p.client_name,sellers.get(p.site_deal_id)?.first ?? null,sellers.get(p.site_deal_id)?.last ?? null) ? sellers.get(p.site_deal_id)?.name : null, rank: actions.findIndex(a => a.statuses.includes(p.status_raw ?? "")) }));
    },
  });
  const rows = (query.data ?? []).filter(p => p.rank >= 0 && (filter < 0 || p.rank === filter) &&
    ([p.seller, p.agent_name, p.client_name, p.policy_number].some(v => v?.toLowerCase().includes(term.trim().toLowerCase())) || !term.trim()))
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
              <span className="block">Sold by {p.seller || "unconfirmed"}{p.agent_name && p.agent_name !== p.seller && " · Writing agent " + p.agent_name}</span>
              <span className="block">{p.policy_number} · Sold {p.sold_on ?? "date unknown"}</span>
              <span className="block">{p.product}{p.face_amount != null && " · $" + Number(p.face_amount).toLocaleString("en-US")}{p.monthly_premium != null && " · $" + Number(p.monthly_premium).toFixed(2) + "/mo"}</span>
              <span className="block text-xs text-muted-foreground">{p.status_raw?.replaceAll("_", " ")} · Last seen {p.last_seen_on ?? "unknown"}</span>
              <span className="mt-1 block">{actions[p.rank].note}</span>
            </PolicyContact>
          </li>;
        })}</ul>}
    </div>}
  </details>;
}
