import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { looseSupabase } from "@/lib/looseSupabase";

export type SellingAgent = { agent_id: string; name: string; agent_code: string };
const normalize = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

// Match a prefix with one missing, extra, changed or transposed letter.
// Short queries stay exact so typing a first initial remains predictable.
function nearPrefix(word: string, q: string) {
  if (q.length < 3) return false;
  let i = 0;
  while (i < q.length && word[i] === q[i]) i++;
  const tail = word.slice(i);
  const rest = q.slice(i);
  return tail.startsWith(rest.slice(1)) || tail.slice(1).startsWith(rest)
    || (tail.length > 0 && tail.slice(1).startsWith(rest.slice(1)))
    || (rest.length > 1 && tail.startsWith(rest[1] + rest[0] + rest.slice(2)));
}
export function sellingMatches(agents: SellingAgent[], search: string) {
  const terms = normalize(search).split(" ").filter(Boolean);
  const score = (a: SellingAgent) => {
    const words = normalize(a.name + " " + (a.agent_code ?? "")).split(" ");
    let points = 0;
    for (const term of terms) {
      if (words.some(w => w === term)) points += 4;
      else if (words.some(w => w.startsWith(term))) points += 3;
      else if (words.some(w => w.includes(term))) points += 2;
      else if (words.some(w => nearPrefix(w, term))) points++;
      else return -1;
    }
    return points;
  };
  return agents.map(agent => ({agent, rank: score(agent)})).filter(x => x.rank >= 0)
    .sort((a,b) => b.rank - a.rank || a.agent.name.localeCompare(b.agent.name)).map(x => x.agent);
}

export function SellingAgentPicker({ userId, onSelect }: { userId: string; onSelect: (agent: SellingAgent) => void }) {
  const [search, setSearch] = useState("");
  const roster = useQuery({
    queryKey: ["pipeline-selling-agents", userId], staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<SellingAgent[]>("pipeline_selling_agents");
      if (error) throw error;
      return data ?? [];
    },
  });
  const matches = sellingMatches(roster.data ?? [], search);
  return <div className="space-y-2">
    <Label htmlFor="jv-agent">Selling agent</Label>
    <Input id="jv-agent" autoFocus autoComplete="off" placeholder="Type a first or last name" value={search} onChange={e => setSearch(e.target.value)} />
    {roster.isLoading ? <p role="status">Loading selling agents…</p> : roster.isError
      ? <Button variant="outline" onClick={() => void roster.refetch()}>Retry selling-agent list</Button>
      : <div className="max-h-64 overflow-y-auto rounded-md border">
        {matches.map(a => <button type="button" className="flex min-h-11 w-full items-center justify-between gap-3 px-3 text-left hover:bg-muted focus-visible:bg-muted" key={a.agent_id} onClick={() => onSelect(a)}>
          <span>{a.name}</span><small className="text-muted-foreground">{a.agent_code}</small>
        </button>)}
        {!matches.length && <p className="p-3 text-sm text-muted-foreground">{search ? "No match. Try part of their first or last name." : "No other selling agents are available."}</p>}
      </div>}
  </div>;
}

export function SharedWith({ clientId, userId }: {clientId: string; userId: string}) {
  const cache = useQueryClient();
  const key = ["pipeline-jv-partners", clientId, userId];
  const partners = useQuery({queryKey: key, queryFn: async () => {
    const {data,error} = await looseSupabase.rpc<SellingAgent[]>("pipeline_jv_partners", {p_client_id:clientId});
    if (error) throw error;
    return data ?? [];
  }});
  const remove = useMutation({mutationFn: async (agentId: string) => {
    const {error} = await looseSupabase.rpc("pipeline_stop_sharing", {p_client_id:clientId,p_agent_id:agentId});
    if (error) throw error;
  }, onSuccess: () => cache.invalidateQueries({queryKey:key})});
  if (partners.isError) return <Button variant="outline" onClick={() => void partners.refetch()}>Retry sharing details</Button>;
  if (!partners.data?.length) return null;
  return <section className="rounded-lg border bg-card p-3"><h2 className="text-sm font-semibold">Shared with</h2>
    {partners.data.map(a => <div key={a.agent_id} className="flex items-center justify-between gap-2">
      <span>{a.name}</span><Button variant="ghost" disabled={remove.isPending} onClick={() => remove.mutate(a.agent_id)} aria-label={`Stop sharing with ${a.name}`}>Stop sharing</Button>
    </div>)}
    {remove.isError && <p role="alert">Sharing could not be stopped. Try again.</p>}
  </section>;
}
