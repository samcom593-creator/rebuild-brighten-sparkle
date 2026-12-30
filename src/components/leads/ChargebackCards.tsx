import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { PolicyContact } from "@/components/deals/PolicyContact";
import { LeadSearchField } from "./LeadWorklistControls";
import { comparePolicies, PolicyOrder, type Order } from "./PolicyOrder";

const price = (n: number | null | undefined) => n == null ? "Unavailable" : n.toLocaleString("en-US", { style: "currency", currency: "USD" });

/** Why a charged-back policy can or cannot be dropped, in the owner's words (lead_chargeback_status). */
const DROP_WORDS: Record<string, string> = {
  ready: "Ready to drop",
  no_phone: "No phone on file",
  name_mismatch: "Phone is under a different name",
  dnc: "Do not call",
  in_pack: "Already in a pack",
  live_policy: "Has a live policy",
  recent: "Charged back under 7 days ago",
  other_agent: "Credited to another agent",
  resold: "Already distributed",
  review: "Needs import review",
  held: "Held by another record",
};

async function dropStatus() {
  const { data, error } = await supabase.rpc("lead_chargeback_status" as never);
  if (error) throw error;
  const rows = (data ?? []) as unknown as { carrier: string; policy_number: string; status: string }[];
  return new Map(rows.map((row) => [row.carrier + ":" + row.policy_number, row.status]));
}

async function chargebacks() {
  // A single policy can generate multiple producer and override adjustments.
  const unique = new Map<string, {carrier:string; number:string; date:string|null; seen:string}>();
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await supabase.from("carrier_book_chargebacks")
      .select("carrier,policy_number,chargeback_on,last_seen_on")
      .order("carrier").order("source").order("ref_id").range(offset, offset + 499);
    if (error) throw error;
    for (const row of data) {
      const number = row.policy_number?.trim();
      if (!number) continue;
      const key = JSON.stringify([row.carrier, number]);
      const old = unique.get(key);
      unique.set(key, { carrier: row.carrier, number,
        date: (old?.date ?? "") > (row.chargeback_on ?? "") ? old!.date : row.chargeback_on,
        seen: old && old.seen > row.last_seen_on ? old.seen : row.last_seen_on });
    }
    if (data.length < 500) break;
  }
  const items = [...unique.values()];
  async function lookup(numbers: string[]) {
    const {data,error} = await supabase.from("carrier_book_policies")
      .select("carrier,policy_number,policy_key,agent_name,client_name,product,monthly_premium,annual_premium,face_amount,effective_on,sold_on,status_raw,status_pre,last_seen_on")
      .in("policy_number", numbers);
    if (error) throw error;
    return data;
  }
  const policies: Awaited<ReturnType<typeof lookup>> = [];
  for (let i=0; i<items.length; i+=75) policies.push(...await lookup(items.slice(i,i+75).map(item=>item.number)));
  return items.map(item => {
    const matches = policies.filter(p => p.carrier === item.carrier && p.policy_number === item.number);
    const policy = matches.length === 1 ? matches[0] : null;
    return {...item, policy, start: policy?.effective_on ?? policy?.sold_on};
  });
}

function DropStatus({ status }: { status: string }) {
  return <p className={status === "ready" ? "font-semibold text-emerald-700 dark:text-emerald-300" : "font-medium"}>
    {status === "ready" ? DROP_WORDS.ready : "Cannot drop · " + (DROP_WORDS[status] ?? DROP_WORDS.held)}
  </p>;
}

export function ChargebackCards({ action }: { action?: ReactNode }) {
  const {user} = useAuth();
  const [order,setOrder] = useState<Order>("");
  const [term,setTerm] = useState("");
  const query = useQuery({queryKey:["chargeback-lead-cards",user?.id],enabled:!!user?.id,queryFn:chargebacks,gcTime:0});
  const drops = useQuery({queryKey:["lead-pool","chargeback-status",user?.id],enabled:!!user?.id,queryFn:dropStatus,retry:false});
  const ready = drops.data ? [...drops.data.values()].filter(status=>status==="ready").length : 0;
  const rows = (query.data ?? []).filter(r=>[r.number,r.carrier,r.policy?.agent_name,r.policy?.client_name,r.policy?.status_raw]
    .some(s=>s?.toLowerCase().includes(term.trim().toLowerCase()))).sort((a,b)=>
      order==="premium" ? comparePolicies(order,a.policy?.monthly_premium,b.policy?.monthly_premium)
      : order ? comparePolicies(order,a.start,b.start) : comparePolicies("new",a.date,b.date));
  return <section className="space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-xl font-semibold">Chargebacks {query.data && <span>({rows.length})</span>}</h2>
      {action}
    </div>
    {drops.data && <p className="text-sm font-medium">{ready} of {drops.data.size} can be dropped now. Each card says why the rest cannot.</p>}
    {drops.isError && <p className="text-sm">Drop status unavailable. <button type="button" className="min-h-11 underline" onClick={()=>void drops.refetch()}>Retry</button></p>}
    <p className="text-sm text-muted-foreground">One card per policy with a recorded chargeback. Verify current coverage before calling. Policy dates use the effective date, then sale date if missing.</p>
    <div className="flex flex-wrap items-end gap-3">
      <LeadSearchField label="Search chargebacks" placeholder="Policyholder, agent, carrier or policy number" value={term} onChange={setTerm}/>
      <PolicyOrder order={order} change={setOrder} initial="Latest chargeback"/>
    </div>
    {query.isError ? <button onClick={()=>void query.refetch()}>Chargebacks unavailable. Retry</button> :
      query.isPending ? <p role="status">Loading chargebacks…</p> : !rows.length ? <p>No matching chargebacks.</p> :
      <ul className="grid items-start gap-3 md:grid-cols-2">{rows.map(({carrier,number,date,seen,policy:p,start})=>
        <li key={carrier+":"+number} className="min-w-0 space-y-2 break-words rounded-xl border bg-card p-4 text-sm">
          <div className="flex flex-wrap justify-between gap-2"><strong>{carrier} · {number}</strong><span>Chargeback {date ?? "date unavailable"}</span></div>
          {drops.data?.has(carrier+":"+number) && <DropStatus status={drops.data.get(carrier+":"+number)!}/>}
          {p ? <PolicyContact policyKey={carrier+":"+p.policy_key}>
            <span className="block text-lg font-semibold">{p.client_name || "Policyholder unavailable"}</span>
            <span className="block">{p.product} · {(p.status_raw || p.status_pre || "Status unavailable").replaceAll("_"," ")}</span>
            <span className="my-2 grid grid-cols-3 gap-1 rounded-lg bg-muted p-2 tabular-nums">
              <span>Monthly<strong className="block">{price(p.monthly_premium)}</strong></span>
              <span>Annual<strong className="block">{price(p.annual_premium)}</strong></span>
              <span>Coverage<strong className="block">{price(p.face_amount)}</strong></span>
            </span>
            <span className="block">Writing agent · {p.agent_name || "Unavailable"}</span>
            <span className="block">{p.effective_on ? "Effective" : "Sold"} {start ?? "date unavailable"} · Status as of {p.last_seen_on}</span>
          </PolicyContact> : <p>Policyholder unavailable · No unique policy match in your book. Chargeback last seen {seen}.</p>}
        </li>)}</ul>}
  </section>;
}
