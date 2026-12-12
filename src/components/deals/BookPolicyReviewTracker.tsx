import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";

type Summary = { invitations: number; requests: number; open: number; overdue: number; resolved: number };

export function BookPolicyReviewTracker() {
  const query = useQuery({
    queryKey: ["book-policy-review-summary"],
    refetchInterval: 60000,
    queryFn: async () => {
      const { data, error } = await supabase.functions.invoke<Summary>("client-service", {
        body: { action: "book_summary" },
      });
      if (error || !data) throw new Error("Campaign totals are unavailable.");
      return data;
    },
  });
  const metrics = [
    ["Invitations recorded as sent", query.data?.invitations],
    ["Review requests", query.data?.requests],
    ["Open callbacks", query.data?.open],
    ["Past due", query.data?.overdue],
    ["Resolved", query.data?.resolved],
  ] as const;
  return <section aria-label="Policy review campaign" className="rounded-xl border bg-card p-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-semibold">Policy review campaign</h2>
      <Link className="inline-flex min-h-10 items-center font-medium underline" to="/dashboard/client-service?intent=book">Open callbacks</Link>
    </div>
    {query.isError ? <button onClick={() => void query.refetch()}>Campaign totals unavailable · Retry</button> :
      <dl className="mt-3 grid grid-cols-2 gap-4 md:grid-cols-5">{metrics.map(([label, value]) =>
        <div key={label}><dt className="text-sm text-muted-foreground">{label}</dt>
          <dd className="text-2xl font-semibold tabular-nums">{value ?? "…"}</dd></div>)}</dl>}
  </section>;
}
