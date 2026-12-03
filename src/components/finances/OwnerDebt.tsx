import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { looseSupabase } from "@/lib/looseSupabase";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
type Policy = { policy: string; amount: number; agent?: string; created: string; source?: string };
type Balance = { source: string; as_of: string; rounded: boolean; total: number; personal: number; team: number; policy_rows: Policy[] };
type Agent = { id: string; name: string; policies: number; affected: number; rows: Policy[]; aliases?: string[]; outstanding_rows?: Policy[] };
function agentLabel(agent: Agent) {
  const aliases = agent.aliases?.filter(name => name.toLowerCase() !== agent.name.toLowerCase()) ?? [];
  return aliases.length ? agent.name + " (" + aliases.join(", ") + ")" : agent.name;
}
const money = (amount: number, rounded = false) => new Intl.NumberFormat("en-US",{ style:"currency",currency:"USD",minimumFractionDigits:rounded ? 0 : 2, maximumFractionDigits:rounded ? 0 : 2 }).format(amount);
export default function OwnerDebt() {
  const { allowed, userId } = useSamPrivateAccess();
  const [person, setPerson] = useState("");
  const { data, error, isPending } = useQuery({ queryKey: ["owner-carrier-debt",userId], enabled: allowed,
    queryFn: async () => { const result = await looseSupabase.rpc<{balance: Balance | null; agents: Agent[]}>("owner_carrier_debt"); if (result.error) throw result.error; return result.data; } });
  if (!allowed) return null;
  const b = data?.balance, a=data?.agents.find(agent=>agent.id===person);
  return <section className="mb-5 space-y-4 rounded-xl border bg-card p-5"><h2 className="text-xl font-bold">Ethos outstanding debt</h2>
    {error ? <p>Carrier balances could not be loaded.</p> : isPending ? <p>Loading balances…</p> : <>
      {b && <><p className="text-sm text-muted-foreground">{b.source} · {b.as_of}{b.rounded && " · Balances rounded to whole dollars"}</p>
      <dl className="grid grid-cols-3 gap-2">{([["Total",b.total],["Personal",b.personal],["Rolled up",b.team]] as const).map(([label,v])=><div key={label}><dt>{label}</dt><dd className="font-bold">{money(v,b.rounded)}</dd></div>)}</dl>
      <details><summary className="cursor-pointer">Outstanding policy detail</summary>{b.policy_rows.map(r=><p key={r.policy}>{r.agent} · {r.policy} · {money(r.amount)} · {r.created}</p>)}</details></>}
      <label className="block">Review an agent’s chargebacks <select className="max-w-full rounded border bg-background p-2" value={person} onChange={e=>setPerson(e.target.value)}>
      <option value="">Select agent</option>{data?.agents.map(v=><option key={v.id} value={v.id}>{agentLabel(v)}</option>)}</select></label>
      {a && <div><strong>{a.policies ? (100*a.affected/a.policies).toFixed(1)+"%" : "Rate unavailable"}</strong><p>{a.affected} of {a.policies} matched Ethos book policies have a commission chargeback.</p>
      {Boolean(a.outstanding_rows?.length) && <section><h3 className="font-semibold">Outstanding carrier debt</h3>
        {a.outstanding_rows?.map(r=><p key={r.policy}>{r.agent} · {r.policy} · {money(r.amount)} · {r.created}</p>)}</section>}
      {a.rows.length > 0 && <h3 className="font-semibold">Commission chargeback history</h3>}
      {a.rows.map((r,index)=><p key={r.policy+"-"+r.created+"-"+index}>{r.policy} · {money(r.amount)} · {r.created}</p>)}</div>}
    </>}
  </section>;
}
