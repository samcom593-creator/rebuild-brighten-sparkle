import { useQuery } from "@tanstack/react-query";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";

interface Hire { hired_on: string; has_login: boolean; last_sign_in_at: string | null; posted_deal: boolean }
export function HireActivationPulse() {
  const today = useBusinessToday();
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["hire-activation-pulse", user?.id, today], enabled: !!user, refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<Hire[]>("my_new_hire_showup", { p_days: 3 });
      if (error) throw error;
      return data ?? [];
    },
  });
  const prior = new Date(today + "T12:00:00Z");
  prior.setUTCDate(prior.getUTCDate() - 1);
  return <section className="rounded-xl border bg-card p-4"><h2 className="font-semibold">New hires · Phoenix</h2>
    {q.isError ? <button onClick={() => void q.refetch()}>Hiring counts unavailable · Retry</button> : !q.data ? <p>Loading hire activity…</p> :
    <table className="mt-2 w-full text-left text-sm"><thead><tr>{["Hired","Agents","Signed in","First deal"].map(label => <th key={label}>{label}</th>)}</tr></thead>
    <tbody>{[[today,"Today"],[prior.toISOString().slice(0,10),"Yesterday"]].map(([day,label]) => {
      const rows = q.data.filter(h => h.hired_on.slice(0,10) === day);
      return <tr key={day}><th>{label}</th><td>{rows.length}</td><td>{rows.filter(h => h.has_login && h.last_sign_in_at).length}</td><td>{rows.filter(h => h.posted_deal).length}</td></tr>;
    })}</tbody></table>}</section>;
}
