import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { looseSupabase } from "@/lib/looseSupabase";

interface SourceRow {
  evidence: "assigned" | "inventory" | "ambiguous" | "unknown";
  category: string | null;
  campaign: string | null;
  batch: string | null;
  calls: number;
  presentations: number;
  sales: number;
}

interface SourceReport {
  calls: number;
  assigned: number;
  inventory: number;
  ambiguous: number;
  unknown: number;
  unresolved_presentations: number;
  presentation_links: number;
  presentation_transcripts: number;
  breakdown: SourceRow[];
  identity_review: { login: string | null; calls: number; presentations: number }[];
}

const labels: Record<SourceRow["evidence"], string> = {
  assigned: "Galaxy assignment",
  inventory: "Inventory match",
  ambiguous: "Conflicting matches",
  unknown: "Source unavailable",
};

export function TrainingCallSources({ days, team, userId }: { days: number; team: boolean; userId: string | undefined }) {
  const report = useQuery({
    queryKey: ["training-call-sources", userId, days, team],
    enabled: Boolean(userId),
    staleTime: 5 * 60_000,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<SourceReport>("readymode_training_sources", { p_days: days, p_team: team });
      if (error || !data) throw error ?? new Error("Missing lead source report");
      return data;
    },
  });
  const stats = report.data;

  return (
    <section className="space-y-3 rounded-lg border p-3 text-sm" aria-label="Lead sources and call data gaps">
      <h3 className="font-semibold">Lead sources and call data gaps</h3>
      {report.isPending && <p role="status" className="text-muted-foreground">Loading lead source evidence…</p>}
      {report.isError && (
        <div className="flex items-center gap-2">
          <p role="alert">Lead source evidence could not be loaded.</p>
          <Button size="sm" variant="outline" onClick={() => void report.refetch()}>Retry</Button>
        </div>
      )}
      {stats && stats.calls === 0 && <p className="text-muted-foreground">No call records in this period.</p>}
      {stats && stats.calls > 0 && (
        <>
          <p className="text-muted-foreground">
            {stats.assigned.toLocaleString()} with a Galaxy assignment · {stats.inventory.toLocaleString()} matched the imported inventory · {stats.ambiguous.toLocaleString()} conflicting · {stats.unknown.toLocaleString()} with source unavailable
          </p>
          <p className="text-muted-foreground">
            {stats.unresolved_presentations} presentations labeled Not Available · {stats.presentation_links} with a vendor recording link · {stats.presentation_transcripts} with a transcript in Galaxy
          </p>
          <details>
            <summary className="cursor-pointer font-medium">Campaign, batch and lead category</summary>
            <div className="mt-2 overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="text-muted-foreground">
                  <tr><th>Evidence</th><th>Category</th><th>Campaign / batch</th><th className="text-right">Calls</th><th className="text-right">Presentations</th><th className="text-right">Sales</th></tr>
                </thead>
                <tbody>{stats.breakdown.map((row) => (
                  <tr className="border-t" key={JSON.stringify([row.evidence, row.category, row.campaign, row.batch])}>
                    <td className="py-1">{labels[row.evidence]}</td><td className="capitalize">{row.category ?? "—"}</td>
                    <td>{[row.campaign, row.batch].filter(Boolean).join(" / ") || "—"}</td>
                    <td className="text-right tabular-nums">{row.calls.toLocaleString()}</td>
                    <td className="text-right tabular-nums">{row.presentations.toLocaleString()}</td>
                    <td className="text-right tabular-nums">{row.sales.toLocaleString()}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">Inventory matches use the same phone and full name. Use the vendor call export to verify the historical batch before attributing purchase ROI.</p>
          </details>
          {team && stats.identity_review.length > 0 && (
            <details>
              <summary className="cursor-pointer font-medium">Review unlinked Readymode logins</summary>
              <ul className="mt-2 space-y-1">
                {stats.identity_review.map((row) => (
                  <li key={row.login ?? "missing-login"}>
                    {row.login === "manager" ? "Manager (shared login)" : row.login ?? "No login supplied"} · {row.calls.toLocaleString()} calls · {row.presentations.toLocaleString()} presentations
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
    </section>
  );
}

interface LeadCallEvidenceRow {
  category: string;
  revealed_leads: number;
  opened_leads: number;
  matched_leads: number;
}

export function TrainingLeadCallEvidence({ days, team, userId }: { days: number; team: boolean; userId?: string }) {
  const evidence = useQuery({
    queryKey: ["training-lead-call-evidence", userId, days, team],
    enabled: Boolean(userId),
    staleTime: 5 * 60_000,
    gcTime: 0,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<LeadCallEvidenceRow[]>("lead_call_evidence_audit", { p_days: days, p_team: team });
      if (error || !data) throw error ?? new Error("Missing lead call evidence");
      return data;
    },
  });
  return (
    <section className="space-y-2 rounded-lg border p-3 text-sm" aria-label="My Leads call evidence">
      <h3 className="font-semibold">My Leads call evidence</h3>
      {evidence.isPending && <p role="status" className="text-muted-foreground">Loading lead activity…</p>}
      {evidence.isError && <p role="alert" className="text-muted-foreground">Lead activity could not be loaded.</p>}
      {evidence.data?.length === 0 && <p className="text-muted-foreground">No number reveals recorded in this period.</p>}
      {!!evidence.data?.length && (
        <div className="overflow-x-auto">
          <table className="w-full text-left">
            <thead className="text-muted-foreground"><tr>
              <th>Category</th><th className="text-right">Number revealed</th>
              <th className="text-right">Call app opened</th><th className="text-right">Readymode call matched</th>
            </tr></thead>
            <tbody>{evidence.data.map((row) => (
              <tr key={row.category} className="border-t">
                <th scope="row" className="py-1.5 font-medium capitalize">{row.category}</th>
                <td className="text-right tabular-nums">{row.revealed_leads.toLocaleString()}</td>
                <td className="text-right tabular-nums">{row.opened_leads.toLocaleString()}</td>
                <td className="text-right tabular-nums">{row.matched_leads.toLocaleString()}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <p className="text-xs text-muted-foreground">Counts are per agent and lead. Google Voice and phone-app calls need their own provider log for verification.</p>
    </section>
  );
}
