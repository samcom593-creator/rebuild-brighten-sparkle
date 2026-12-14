import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";

const pageSize = 25;

export function ChubbInventory() {
  const { user } = useAuth();
  const [page, setPage] = useState(0);
  const inventory = useQuery({
    queryKey: ["chubb-import-inventory", user?.id, page],
    enabled: Boolean(user),
    queryFn: async () => {
      const start = page * pageSize;
      const { data, count, error } = await supabase.from("client_leads")
        .select("id,first_name,last_name,phone_digits", { count: "exact" })
        .eq("lead_type", "CHUBB leads").order("last_name").order("id")
        .range(start, start + pageSize - 1);
      if (error) throw error;
      return { rows: data, count: count ?? 0 };
    },
  });
  return (
    <section className="rounded-lg border p-4" aria-label="CHUBB leads">
      <h2 className="font-semibold">CHUBB leads</h2>
      {inventory.isError ? <Button onClick={() => void inventory.refetch()}>Retry loading CHUBB leads</Button>
        : !inventory.data ? <p role="status">Loading imported leads…</p> : <>
          <p className="text-sm text-muted-foreground">{inventory.data.count.toLocaleString()} imported records</p>
          <details><summary className="cursor-pointer py-2">View CHUBB leads</summary>
            <table className="w-full text-left text-sm"><thead><tr><th>Client</th><th>Phone</th></tr></thead>
              <tbody>{inventory.data.rows.map(row => <tr key={row.id}><td>{[row.first_name, row.last_name].filter(Boolean).join(" ") || "Name unavailable"}</td><td>{row.phone_digits || "Unavailable"}</td></tr>)}</tbody>
            </table>
            <div className="mt-2 flex items-center gap-2"><Button disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</Button>
              <span>Page {page + 1}</span><Button disabled={(page + 1) * pageSize >= inventory.data.count} onClick={() => setPage(page + 1)}>Next</Button></div>
          </details>
        </>}
    </section>
  );
}
