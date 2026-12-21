import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { supabase } from "@/integrations/supabase/client";
import { contactLinkProps, formatPhoneDisplay, phoneHref } from "@/lib/phone";
import { LeadPagination, LeadSearchField } from "./LeadWorklistControls";
import { matchesLeadQuery } from "@/lib/leadWorklist";

const PAGE_SIZE = 25;
const FILTERS = [
  ["Lapse-Pending", "Lapse pending"],
  ["Lapsed", "Lapsed"],
  ["In-Force", "Active"],
  ["", "All policies"],
] as const;

type CallRow = {
  key: string;
  name: string;
  status: string;
  phone: string | null;
  doNotCall: boolean;
  asOf: string;
  effectiveDate: string | null;
  terminationDate: string | null;
  lastDraft: string | null;
  paidThrough: string | null;
};

export function CombinedServiceCalls() {
  const { user } = useAuth();
  const [status, setStatus] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const list = useQuery({
    queryKey: ["combined-service-call-list", user?.id],
    enabled: Boolean(user),
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("combined_service_call_list");
      if (error) throw error;
      return Array.isArray(data) ? data as CallRow[] : [];
    },
  });
  const rows = list.data ?? [];
  const matches = rows.filter(row =>
    (!status || row.status === status) && matchesLeadQuery(search, [row.name, row.key], [row.phone]),
  );
  const currentPage = Math.min(page, Math.max(0, Math.ceil(matches.length / PAGE_SIZE) - 1));

  return (
    <section aria-label="Combined policy calls" className="space-y-4 rounded-xl border bg-card p-4">
      <div>
        <h2 className="text-lg font-semibold">Combined policy calls</h2>
        {rows[0] && <p className="text-sm text-muted-foreground">Carrier snapshot {rows[0].asOf}</p>}
      </div>
      <div role="group" aria-label="Filter Combined policy calls" className="flex flex-wrap gap-2">
        {FILTERS.map(([value, label]) => (
          <Button type="button" key={value} variant={status === value ? "default" : "outline"} aria-pressed={status === value}
            onClick={() => { setStatus(value); setPage(0); }}>
            {label}{list.data && ` (${value ? rows.filter(row => row.status === value).length : rows.length})`}
          </Button>
        ))}
      </div>
      <LeadSearchField label="Search Combined calls" placeholder="Client name or policy number" value={search} onChange={value => { setSearch(value); setPage(0); }} />
      {list.isError ? <Button variant="outline" onClick={() => void list.refetch()}>Retry Combined calls</Button>
        : list.isPending ? <p role="status">Loading Combined calls…</p>
        : !matches.length ? <p>No policies match these filters.</p>
        : (
          <ul className="divide-y rounded-lg border">
            {matches.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE).map(row => {
              const href = row.phone && !row.doNotCall ? phoneHref(row.phone) : null;
              return (
                <li key={row.key} className="grid gap-2 p-3 text-sm sm:grid-cols-[1.5fr_1fr_auto]">
                  <div className="min-w-0">
                    <strong>{row.name}</strong>
                    <p className="text-muted-foreground">{row.status} · {row.key}</p>
                  </div>
                  <div>
                    <p>Last confirmed draft <span className="font-medium">{row.lastDraft || "Unavailable"}</span></p>
                    <p className="text-muted-foreground">Paid through {row.paidThrough || "unavailable"}</p>
                    <p className="text-muted-foreground">Effective {row.effectiveDate || "unavailable"}</p>
                    {row.terminationDate && <p className="text-muted-foreground">Ended {row.terminationDate}</p>}
                  </div>
                  {href && row.phone ? <Button asChild variant="outline">
                    <a href={href} {...contactLinkProps(href)}>Call {formatPhoneDisplay(row.phone)}</a>
                  </Button> : <p className="self-center text-muted-foreground">{row.doNotCall ? "Do not call" : "Phone unavailable"}</p>}
                </li>
              );
            })}
          </ul>
        )}
      <LeadPagination page={currentPage} pageSize={PAGE_SIZE} total={matches.length} onPageChange={setPage} label="Combined calls" />
    </section>
  );
}
