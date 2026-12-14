import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { formatPhoneDisplay } from "@/lib/phone";
import { stateLabel } from "@/lib/leadStates";
import { LeadPagination } from "./LeadWorklistControls";

const PAGE_SIZE = 25;

export function ChubbInventory() {
  const { user } = useAuth();
  const [page, setPage] = useState(0);
  const inventory = useQuery({
    queryKey: ["chubb-import-inventory", user?.id, page],
    enabled: Boolean(user),
    queryFn: async () => {
      const start = page * PAGE_SIZE;
      const { data, count, error } = await supabase.from("client_leads")
        .select("id,first_name,last_name,phone_digits,city,state", { count: "exact" })
        .eq("lead_type", "CHUBB leads").order("last_name").order("id")
        .range(start, start + PAGE_SIZE - 1);
      if (error) throw error;
      return { rows: data, count: count ?? 0 };
    },
  });
  const data = inventory.data;

  return (
    <details className="group overflow-hidden rounded-xl border border-border bg-card">
      <summary className="flex min-h-16 cursor-pointer list-none items-center justify-between gap-4 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <span className="font-semibold text-foreground">Chubb policyholders</span>
        <span className="flex items-center gap-3 text-sm text-muted-foreground">
          {data ? <span className="tabular-nums">{data.count.toLocaleString()} imported</span> : null}
          <ChevronDown className="size-4 shrink-0 transition-transform group-open:rotate-180" aria-hidden="true" />
        </span>
      </summary>
      <div className="space-y-3 border-t border-border p-4">
        {inventory.isError ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">Couldn’t load the Chubb records.</p>
            <Button type="button" variant="outline" onClick={() => void inventory.refetch()}>Retry</Button>
          </div>
        ) : !data ? (
          <p role="status" className="text-sm text-muted-foreground">Loading policyholders…</p>
        ) : data.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">No policyholders found on this page.</p>
        ) : (
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border" aria-label="Chubb policyholders">
            {data.rows.map((row) => {
              const name = [row.first_name?.trim(), row.last_name?.trim()].filter(Boolean).join(" ") || "Name unavailable";
              const location = [row.city?.trim(), row.state?.trim() ? stateLabel(row.state.trim().toUpperCase()) : null].filter(Boolean).join(", ");
              return (
                <li key={row.id} className="flex flex-wrap items-center justify-between gap-x-5 gap-y-1 px-4 py-3 hover:bg-muted/30">
                  <div className="min-w-0">
                    <p className="break-words text-sm font-semibold text-foreground">{name}</p>
                    {location ? <p className="text-sm text-muted-foreground">{location}</p> : null}
                  </div>
                  <span className="whitespace-nowrap text-sm tabular-nums text-foreground">
                    {row.phone_digits ? formatPhoneDisplay(row.phone_digits) : "Phone unavailable"}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {data ? <LeadPagination page={page} pageSize={PAGE_SIZE} total={data.count} onPageChange={setPage} label="Chubb policyholders" /> : null}
      </div>
    </details>
  );
}
