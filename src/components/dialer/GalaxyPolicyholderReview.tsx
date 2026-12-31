import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { leadLocalTime } from "@/lib/galaxyDialer";
import { formatPhoneDisplay } from "@/lib/phone";

type Policyholder = {
  id: string; first_name?: string; last_name?: string; phone?: string; email?: string;
  state?: string; city?: string; address?: string; zip?: string; age?: number; dob?: string;
  carrier?: string; product?: string; monthly_premium?: number; annual_premium?: number;
  face_amount?: number; policy_date?: string; policy_number?: string; original_agent?: string;
  calling_window_open?: boolean; due?: boolean; attempted?: boolean;
};
const usd = (x?: number) => typeof x === "number" && x > 0
  ? x.toLocaleString("en-US", { style: "currency", currency: "USD" }) : "Not on file";

export function GalaxyPolicyholderReview({ userId }: {userId: string}) {
  const [open, setOpen] = useState(false);
  const records = useQuery({
    queryKey: ["galaxy-dialer", "private-policyholder-review", userId], enabled: open,
    gcTime: 0, staleTime: 0, refetchInterval: 60_000, retry: 1,
    queryFn: async (): Promise<Policyholder[]> => {
      const { data, error } = await supabase.rpc("galaxy_my_policyholder_queue_review" as never);
      if (error) throw error;
      const rows: unknown = data;
      if (!Array.isArray(rows) || !rows.every(row => row && typeof row.id === "string")) {
        throw new Error("Could not verify the policyholder list.");
      }
      return rows as Policyholder[];
    },
  });
  const rows = records.isError || records.isPaused ? undefined : records.data;
  const ready = (row: Policyholder) => row.calling_window_open && row.due && !row.attempted;
  return <section className="galaxy-dialer__leads text-left" aria-label="Policyholders">
    <button type="button" className="galaxy-dialer__calls-link" aria-expanded={open} onClick={() => setOpen(!open)}>
      {open ? "Hide policyholders" : "Review policyholders"}
    </button>
    {open && <div className="space-y-2">
      <p>Choose POS · Policyholders above to start calling. The dialer checks each number again.</p>
      <p className="text-xs">Confirm the coverage and monthly cost with the client. Local time is estimated by state.</p>
      {records.isPending && !records.isPaused && <p role="status">Loading policyholders…</p>}
      {(records.isError || records.isPaused) && <button className="min-h-11 underline" type="button" onClick={() => void records.refetch()}>Couldn't load. Retry</button>}
      {rows && <p>{rows.length} policyholders · {rows.filter(ready).length} due inside calling hours</p>}
      <div className="max-h-[26rem] space-y-2 overflow-y-auto">
        {rows?.map(r => <details key={r.id} className="rounded-lg border border-border p-3">
          <summary className="min-h-11 cursor-pointer break-words">
            <strong>{[r.first_name,r.last_name].filter(Boolean).join(" ") || "Name not on file"}</strong>
            <span className="ml-2">{[r.state, leadLocalTime(r.state)].filter(Boolean).join(" ")} · {r.attempted ? "Already tried" : ready(r) ? "Due now" : !r.calling_window_open ? "Outside calling hours" : "Scheduled"}</span>
            <span className="block">{r.carrier || "Carrier unknown"} · {r.monthly_premium ? usd(r.monthly_premium) + " monthly" : r.annual_premium ? usd(r.annual_premium) + " yearly" : "Confirm premium"} · {r.face_amount ? usd(r.face_amount) + " coverage" : "Confirm coverage"}</span>
          </summary>
          <dl className="mt-2 grid grid-cols-2 gap-2 text-sm">
            {[
              ["Phone",r.phone ? formatPhoneDisplay(r.phone) : null],["Email",r.email],["Age",r.age],["Date of birth",r.dob],
              ["Address",[r.address,r.city,r.state,r.zip].filter(Boolean).join(", ")],["Product",r.product],
              ["Monthly premium",usd(r.monthly_premium)],["Annual premium",usd(r.annual_premium)],["Face amount",usd(r.face_amount)],
              ["Policy number",r.policy_number],["Policy date",r.policy_date],["Original agent",r.original_agent],
            ].map(([label,value]) => <div key={String(label)}><dt className="text-xs opacity-70">{label}</dt><dd className="break-words">{value || "Not on file"}</dd></div>)}
          </dl>
        </details>)}
      </div>
    </div>}
  </section>;
}
