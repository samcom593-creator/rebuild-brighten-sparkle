import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { money } from "@/lib/galaxyDialerAnalytics";
import "@/styles/galaxy-dialer-analytics.css";

interface Carrier { carrier: string; in_force: number; lapsed: number; in_force_alp: number }
function retention(active: number, lost: number) {
  return active + lost ? (100 * active / (active + lost)).toFixed(1) + "%" : "—";
}
export default function PolicyRetention() {
  const { user } = useAuth();
  const q = useQuery({ queryKey: ["policy-retention", user?.id], enabled: !!user, queryFn: async () => {
    const { data, error } = await looseSupabase.from<Carrier>("v_book_persistency").select("carrier,in_force,lapsed,in_force_alp");
    if (error) throw error;
    return (data ?? []).filter(row => row.carrier !== "__ALL__").sort((a,b) => Number(b.lapsed) - Number(a.lapsed));
  } });
  const rows = q.data ?? [];
  const active = rows.reduce((n,r) => n + Number(r.in_force), 0);
  const lost = rows.reduce((n,r) => n + Number(r.lapsed), 0);
  return <main className="gda"><header className="gda__bar"><h1 className="gda__title">Policy <span>retention</span></h1>
    <Link className="gda__back" to="/dashboard/book-of-business">Open book of business</Link></header>
    {q.isError ? <button onClick={() => void q.refetch()}>Policy counts unavailable · Retry</button> : q.isPending ? <p>Loading policies…</p> :
    <section className="gda__card"><h2>{retention(active,lost)} retained · {active.toLocaleString()} in force · {lost.toLocaleString()} lapsed or at risk</h2>
    <p className="gda__note">Share in force among policies classified as in force, lapsed, cancelled or at risk. Ethos and Combined use carrier records. Other carriers use the historical AgentLink book.</p>
    {rows.length ? <div className="gda__scroll"><table className="gda__table"><thead><tr>{["Carrier","In force","Lapsed / at risk","Retained","In-force annual premium"].map(h => <th key={h}>{h}</th>)}</tr></thead>
    <tbody>{rows.map(r => <tr key={r.carrier}><td>{r.carrier || "Unknown carrier"}</td><td>{r.in_force}</td><td>{r.lapsed}</td><td>{retention(Number(r.in_force),Number(r.lapsed))}</td><td>{money(Number(r.in_force_alp))}</td></tr>)}</tbody></table></div> : <p>No carrier policy counts available.</p>}</section>}</main>;
}
