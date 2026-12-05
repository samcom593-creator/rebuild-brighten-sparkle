import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";

const reports = {
  closers: { label: "Agency closers · last 30 days", columns: { closer: "Closer", deals: "Posted deals", ap: "Posted annual premium" } },
  agents: { label: "POS agent results", columns: { agent: "Dialer agent", logged_calls: "Calls", completed_sale_dispositions: "Marked sold", team_recordings: "Training calls", worked_examples: "Worked examples" } },
  posLeads: { label: "POS follow-ups", columns: { rm_lead_id: "ReadyMode lead ID", state: "State", opportunity: "Opportunity", last_outcome: "Last outcome", attempts: "Attempts" } },
  marketingLeads: { label: "Unworked marketing leads", columns: { lead_id: "Lead ID", state: "State", tier: "Tier", lead_date: "Lead date" } },
  calls: { label: "POS call analytics", columns: { call_started_at: "Call date", agent: "Agent", disposition: "Dialer outcome", file_status: "Source audio", grade: "Grade", objections: "Objections", handled: "Handled", recorded_seconds: "Recorded seconds", quiet_percent: "Quiet %", team_visible: "In training", call_id: "Call ID" } },
};
type ReportKey = keyof typeof reports;
type Row = Record<string, string | number | boolean | null>;
interface Snapshot { refreshed_at: string; data: Record<ReportKey, Row[]> }
const PAGE_SIZE = 10;

function display(key: string, value: Row[string]) {
  if (value == null || value === "") return "—";
  if (key === "ap") return Number(value).toLocaleString("en-US", { style: "currency", currency: "USD" });
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (key === "call_started_at") return new Date(String(value)).toLocaleString();
  return String(value);
}

export function PosOwnerReport() {
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState<ReportKey>("closers");
  const [page, setPage] = useState(0);
  const q = useQuery({
    queryKey: ["pos-owner-report", user?.id], enabled: !!user && open, staleTime: 60_000, gcTime: 0,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("pos_owner_report" as never);
      if (error) throw error;
      return data as unknown as Snapshot | null;
    },
  });
  const rows = q.data?.data[key] ?? [];
  const columns = Object.entries(reports[key].columns);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / PAGE_SIZE) - 1));
  const start = currentPage * PAGE_SIZE;
  return (
    <div className="w-full space-y-3">
      <Button type="button" variant="outline" aria-expanded={open} aria-controls="pos-field-report" onClick={() => setOpen(!open)}>
        {open ? "Close POS report" : "Open POS report and lead lists"}
      </Button>
      {open && <section id="pos-field-report" aria-label="POS field report" className="space-y-3">
        {q.isError ? <Button variant="outline" onClick={() => void q.refetch()}>Retry POS report</Button>
          : q.isPending ? <p role="status">Loading POS report…</p>
          : !q.data ? <p>No field report is available yet.</p> : <>
            <div className="flex flex-wrap items-center gap-3">
              <select aria-label="POS report view" className="max-w-full rounded-md border border-input bg-background p-2 text-sm" value={key}
                onChange={e => { setKey(e.target.value as ReportKey); setPage(0); }}>
                {(Object.keys(reports) as ReportKey[]).map(k => <option key={k} value={k}>{reports[k].label}</option>)}
              </select>
              <span className="text-xs text-muted-foreground">Updated {new Date(q.data.refreshed_at).toLocaleString()}</span>
            </div>
            {(key === "posLeads" || key === "marketingLeads") && <p className="text-sm text-muted-foreground">Availability reflects the report time. Lead Manager checks current holds again when you assign a pack.</p>}
            {rows.length ? <>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">{reports[key].label}</caption>
                  <thead><tr>{columns.map(([field, label]) => <th scope="col" key={field} className="whitespace-nowrap border-b px-3 py-2">{label}</th>)}</tr></thead>
                  <tbody>{rows.slice(start, start + PAGE_SIZE).map(row => <tr key={String(row.call_id ?? row.rm_lead_id ?? row.lead_id ?? row.closer ?? row.agent)}>
                    {columns.map(([field]) => <td className="border-b px-3 py-2" key={field}>{display(field, row[field])}</td>)}
                  </tr>)}</tbody>
                </table>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm">{start + 1}–{Math.min(start + PAGE_SIZE, rows.length)} of {rows.length}</span>
                {rows.length > PAGE_SIZE && <>
                  <Button size="sm" variant="outline" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</Button>
                  <Button size="sm" variant="outline" disabled={start + PAGE_SIZE >= rows.length} onClick={() => setPage(currentPage + 1)}>Next</Button>
                </>}
              </div>
            </> : <p>No rows in this report.</p>}
          </>}
      </section>}
    </div>
  );
}
