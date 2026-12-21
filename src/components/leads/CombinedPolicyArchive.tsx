import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { LeadPagination } from "./LeadWorklistControls";

const PAGE_SIZE = 25;
const fieldStyle = "h-10 rounded-md border bg-background px-3 text-sm";
const fieldLabels = [
  "Mobile Phone", "Alternate Phone", "Email", "DOB", "Address", "Street", "City", "State",
  "ZIP", "Gender", "Beneficiary", "Face Amount", "Monthly Premium", "Annual Premium",
  "Commissionable Premium", "Application Date", "Submitted Time", "Issue Date",
  "Termination Date", "State of Issue", "Writing Code", "Advance Eligible",
];

function PolicyDetails({ userId, policyNumber }: { userId: string; policyNumber: string }) {
  const query = useQuery({
    queryKey: ["combined-policy-details", userId, policyNumber],
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.from("combined_policy_archive")
        .select("details").eq("policy_number", policyNumber).single();
      if (error) throw error;
      return data.details;
    },
  });
  if (query.isError) {
    return <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Retry policy details</Button>;
  }
  if (query.isPending) return <p role="status">Loading policy details…</p>;
  const record = query.data;
  if (!record || typeof record !== "object" || Array.isArray(record)) return <p>Client details unavailable.</p>;
  return (
    <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {fieldLabels.map(label => {
        const value = record[label];
        if (typeof value !== "string" && typeof value !== "number") return null;
        return (
          <div key={label}>
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="whitespace-pre-line break-words">{value}</dd>
          </div>
        );
      })}
    </dl>
  );
}

function ContractHierarchy({ userId }: { userId: string }) {
  const [search, setSearch] = useState("");
  const query = useQuery({
    queryKey: ["combined-contract-archive", userId],
    staleTime: 300_000,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.from("combined_contract_archive")
        .select("contract_id,agent_name,writing_code,upline,status,observed_on")
        .order("upline").order("agent_name").order("contract_id").limit(1000);
      if (error) throw error;
      return data;
    },
  });
  if (query.isError) return <Button variant="outline" onClick={() => void query.refetch()}>Retry hierarchy</Button>;
  if (query.isPending) return <p role="status">Loading carrier hierarchy…</p>;
  const term = search.trim().toLowerCase();
  const contracts = query.data.filter(row =>
    [row.agent_name, row.upline, row.writing_code].some(value => value?.toLowerCase().includes(term)),
  );
  return (
    <>
      <div className="flex flex-wrap items-center gap-3">
        <input type="search" aria-label="Search carrier hierarchy" placeholder="Search agent, upline or code" className={fieldStyle}
          value={search} onChange={event => setSearch(event.target.value)} />
        <p className="text-sm text-muted-foreground">{contracts.length} of {query.data.length} carrier contracts</p>
      </div>
      <div className="overflow-x-auto rounded-lg border">
        <table aria-label="Combined carrier hierarchy" className="w-full text-left text-sm">
          <thead className="bg-muted/50">
            <tr>{["Agent", "Upline", "Writing code", "Contract status"].map(label => <th scope="col" key={label} className="p-3">{label}</th>)}</tr>
          </thead>
          <tbody className="divide-y">
            {contracts.map(row => (
              <tr key={row.contract_id}>
                <td className="p-3 font-medium">{row.agent_name}</td>
                <td className="p-3">{row.upline || "Unavailable"}</td>
                <td className="p-3 tabular-nums">{row.writing_code || "Unavailable"}</td>
                <td className="p-3">{row.status || "Unavailable"}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {!contracts.length && <p className="p-3 text-sm">No matching carrier contracts.</p>}
      </div>
    </>
  );
}

export function CombinedPolicyArchive({ userId }: { userId: string }) {
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [writer, setWriter] = useState("");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  const [showHierarchy, setShowHierarchy] = useState(false);
  const query = useQuery({
    queryKey: ["combined-policy-archive", userId],
    staleTime: 60_000,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.from("combined_policy_archive")
        .select("policy_number,insured,product,writing_agent,status,effective_date,observed_on,source")
        .order("observed_on", { ascending: false }).order("insured").order("policy_number").limit(1000);
      if (error) throw error;
      return data;
    },
  });

  const policies = query.data ?? [];
  const statuses = [...new Set(policies.map(row => row.status))].sort();
  const writers = [...new Set(policies.flatMap(row => row.writing_agent ? [row.writing_agent] : []))].sort();
  const term = search.trim().toLowerCase();
  const filtered = policies.filter(row => (
    (!status || row.status === status) && (!writer || row.writing_agent === writer) &&
    [row.insured, row.policy_number, row.writing_agent].some(value => value?.toLowerCase().includes(term))
  ));
  const carrier = policies.filter(row => row.source === "carrier");
  const active = carrier.filter(row => row.status === "In-Force").length;
  const pageNumber = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));

  return (
    <section aria-label="Combined / Chubb book of business" className="space-y-4 p-4">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-lg font-semibold">Combined / Chubb book of business</h3>
          {policies.length > 0 && <p className="text-sm text-muted-foreground">
            {policies.length} policies · {carrier.length} carrier-verified · {active} in force · {policies.length - carrier.length} older Galaxy records
          </p>}
          {carrier[0] && <p className="text-xs text-muted-foreground">Carrier snapshot <time>{carrier[0].observed_on}</time></p>}
        </div>
        <Button size="sm" variant="outline" aria-pressed={showHierarchy} onClick={() => setShowHierarchy(!showHierarchy)}>
          {showHierarchy ? "Back to policies" : "Carrier hierarchy"}
        </Button>
      </header>
      {showHierarchy ? <ContractHierarchy userId={userId} /> : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <input type="search" aria-label="Search Combined policies" placeholder="Client, policy number or agent" className={fieldStyle}
              value={search} onChange={event => { setSearch(event.target.value); setPage(0); }} />
            <select aria-label="Filter Combined policy status" className={fieldStyle} value={status}
              onChange={event => { setStatus(event.target.value); setPage(0); }}>
              <option value="">All statuses</option>
              {statuses.map(label => <option key={label}>{label}</option>)}
            </select>
            <select aria-label="Filter Combined writing agent" className={fieldStyle} value={writer}
              onChange={event => { setWriter(event.target.value); setPage(0); }}>
              <option value="">All writing agents</option>
              {writers.map(label => <option key={label}>{label}</option>)}
            </select>
          </div>
          {query.isError ? <Button variant="outline" onClick={() => void query.refetch()}>Retry policies</Button>
            : query.isPending ? <p role="status">Loading Combined policies…</p>
            : !filtered.length ? <p className="text-sm">No matching policies.</p>
            : (
              <ul aria-label="Combined policies" className="divide-y rounded-lg border">
                {filtered.slice(pageNumber * PAGE_SIZE, (pageNumber + 1) * PAGE_SIZE).map(row => (
                  <li key={row.policy_number} className="p-3">
                    <button type="button" aria-expanded={selected === row.policy_number}
                      onClick={() => setSelected(selected === row.policy_number ? null : row.policy_number)}
                      className="grid w-full gap-2 rounded text-left sm:grid-cols-[1.5fr_1fr_1fr]">
                      <span>
                        <span className="block font-semibold">{row.insured}</span>
                        <span className="text-sm text-muted-foreground">{row.policy_number} · {row.product || "Product unavailable"}</span>
                      </span>
                      <span>
                        <span className="block text-sm font-semibold">{row.status}</span>
                        <span className="text-xs text-muted-foreground">{row.source === "carrier" ? "Carrier verified" : "Older Galaxy record"} · {row.observed_on}</span>
                      </span>
                      <span className="text-sm">{row.writing_agent || "Writing agent unavailable"}<span className="block text-xs text-muted-foreground">Effective {row.effective_date || "date unavailable"}</span></span>
                    </button>
                    {selected === row.policy_number && <div className="mt-3 rounded-lg border bg-muted/30 p-3 text-sm">
                      <PolicyDetails userId={userId} policyNumber={row.policy_number} />
                    </div>}
                  </li>
                ))}
              </ul>
            )}
          <LeadPagination page={pageNumber} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} label="Combined policies" />
        </>
      )}
    </section>
  );
}
