import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { OWNER_SALES_KEY, saleStanding, salesSummary, type OwnerDialerSales } from "@/lib/galaxyDialerAnalytics";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", { timeZone: "America/Phoenix", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });

/**
 * Every Sold on the dialer and whether its deal was posted (Sam 12-10). Not posted comes first, with what Ethos shows for
 * that client, so a sale written with another carrier or never written stands out.
 */
export function DialerSalesCard({ days }: { days: number }) {
  const q = useQuery({
    queryKey: [...OWNER_SALES_KEY, days], refetchInterval: 60_000, staleTime: 30_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_owner_dialer_sales", { p_days: days });
      if (error) throw new Error(error.message);
      return data as OwnerDialerSales;
    },
  });
  const sales = q.data?.sales ?? [];
  return (
    <section className="gda__card gda__card--wide" aria-label="Sold on the dialer">
      <h2>Sold on the dialer · last {days} days{sales.length ? ` · ${salesSummary(sales)}` : ""}</h2>
      {q.isError ? <p className="gda__note" role="alert">The sales did not load: {(q.error as Error).message}</p> : null}
      {q.isSuccess && sales.length === 0 ? <p className="gda__note">Nobody has marked a call Sold in this window.</p> : null}
      {sales.length ? (
        <div className="gda__scroll">
          <table className="gda__table gda__sales">
            <thead><tr><th>When</th><th>Agent</th><th>Client</th><th>State</th><th>Deal</th></tr></thead>
            <tbody>
              {sales.map((s) => {
                const st = saleStanding(s);
                return (
                  <tr key={s.id} className={`gda__sale gda__sale--${st.tone}`}>
                    <td>{when(s.sold_at)}</td><td>{s.agent}</td><td>{s.client}</td><td>{s.state ?? ""}</td>
                    <td className={st.tone === "posted" ? "is-money" : undefined}>{st.text}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
      <p className="gda__note" style={{ marginTop: "0.5rem" }}>Agents see their own unposted sales on the dialer until they post or tap Not a sale. Ethos is matched by first name and last initial, the way Ethos stores clients.</p>
    </section>
  );
}
