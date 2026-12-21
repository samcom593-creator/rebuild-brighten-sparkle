import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { formatPhoneDisplay } from "@/lib/phone";
import { stateLabel } from "@/lib/leadStates";
import { matchesLeadQuery } from "@/lib/leadWorklist";
import { LeadPagination } from "./LeadWorklistControls";

const PAGE_SIZE = 25;

export function LeadContactInventory() {
  const { user } = useAuth();
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const contacts = useQuery({
    queryKey: ["lead-manager-contact-inventory", user?.id],
    enabled: Boolean(user),
    gcTime: 0,
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("lead_manager_contact_inventory");
      if (error) throw error;
      return data;
    },
  });
  const rows = contacts.data ?? [];
  const matches = rows.filter(row => matchesLeadQuery(search,
    [row.first_name, row.last_name, [row.first_name, row.last_name].join(" "), row.email, row.city, row.state, ...row.sources],
    [row.phone],
  ));
  const pageNumber = Math.min(page, Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1));

  return (
    <section aria-label="Contact inventory" className="space-y-4 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Contact inventory</h2>
          {contacts.data && <p className="text-sm text-muted-foreground">{rows.length.toLocaleString()} {rows.length === 1 ? "contact" : "contacts"}</p>}
        </div>
        <input aria-label="Search inventory contacts" type="search" placeholder="Name, phone or email"
          className="h-11 w-full rounded-md border bg-background px-3 text-sm sm:w-64"
          value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
      </div>
      {contacts.isError ? <Button variant="outline" onClick={() => void contacts.refetch()}>Retry contacts</Button>
        : contacts.isPending ? <p role="status" className="text-sm">Loading contacts…</p>
        : !matches.length ? <p className="text-sm">No matching contacts.</p>
        : (
          <ul className="divide-y rounded-lg border">
            {matches.slice(pageNumber * PAGE_SIZE, (pageNumber + 1) * PAGE_SIZE).map(row => (
              <li key={row.contact_key} className="grid gap-1 p-3 text-sm sm:grid-cols-3 sm:gap-3">
                <div>
                  <div className="font-medium">{[row.first_name, row.last_name].filter(Boolean).join(" ") || "Name unavailable"}</div>
                  <div className="text-muted-foreground">{row.sources.join(" · ")}</div>
                </div>
                <div className="min-w-0 break-words">
                  {row.phone && <div>{formatPhoneDisplay(row.phone)}</div>}
                  {row.email && <div>{row.email}</div>}
                </div>
                <div>{[row.city, row.state && stateLabel(row.state.trim().toUpperCase())].filter(Boolean).join(", ")}</div>
              </li>
            ))}
          </ul>
        )}
      <LeadPagination page={pageNumber} pageSize={PAGE_SIZE} total={matches.length} onPageChange={setPage} label="Contacts" />
    </section>
  );
}
