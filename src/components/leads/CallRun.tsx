import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { looseSupabase } from "@/lib/looseSupabase";
import { leadLocalTime } from "@/lib/galaxyDialer";
import { callStage, stages } from "@/lib/callStages";

const measures = ["calls","reached","quoted","sold"] as const;

export function CallRun({ actor, clock, next }: {actor?:string; clock:number; next?:string}) {
  const qc = useQueryClient();
  const day = new Date(clock).toLocaleDateString("en-CA",{timeZone:"America/Phoenix"});
  const today = useQuery({
    queryKey:["lead-call-today",actor,day], enabled:!!actor,
    queryFn:async () => {
      const {data,error} = await looseSupabase.rpc<Record<string,number>>("my_lead_call_today");
      if (error || !data || !measures.every(k=>Number.isFinite(data[k]))) throw new Error("Counts unavailable");
      return data;
    },retry:false,
  });
  useEffect(() => {
    if (!next) return;
    // Prefetch the same redacted details as the card. Never reveal a number here.
    void qc.prefetchQuery({
      queryKey:["my-lead-detail",next], staleTime:300000,
      queryFn:async () => {
        const {data,error} = await looseSupabase.rpc("my_lead_detail",{p_item:next});
        if (error) throw new Error("Details unavailable");
        return data;
      },
    });
  },[next,qc]);
  if (today.isLoading) return <Skeleton className="h-5 w-64"/>;
  if (!today.data) return null;
  return <p className="flex flex-wrap gap-x-2 text-xs tabular-nums text-muted-foreground" aria-live="polite">
    Today {measures.map(key=><span key={key}><strong className="text-foreground">{today.data[key]}</strong> {key}</span>)}
  </p>;
}

export function CallContext({lead,clock}:{
  lead:{state:string|null; status:string; attrs:Record<string,unknown>|null}; clock:number;
}) {
  const time = leadLocalTime(lead.state,new Date(clock));
  const date = String(lead.attrs?.policy_date ?? lead.attrs?.sort_policy_date ?? "").slice(0,10);
  const start = Date.parse(date+"T12:00:00Z");
  const policyDate = Number.isFinite(start) ? new Date(start).toLocaleDateString("en-US",{
    timeZone:"America/Phoenix",month:"short",day:"numeric",year:"numeric",
  }) : null;
  return <div className="space-y-1">
    <div className="flex flex-wrap items-center gap-x-2 text-sm">
      <strong className="text-primary">{stages[callStage(lead)]}</strong>
      {time && <span>{time} client time</span>}
      {policyDate && <span>Started {policyDate}</span>}
    </div>
    {(policyDate || lead.attrs?.policy_carrier || lead.attrs?.policyholder === true) &&
      <p className="text-sm text-muted-foreground">{lead.attrs?.pos_departed_producer === true
        ? "Their original agent has left. Offer a policy review."
        : "Check whether the coverage still fits their budget."}</p>}
  </div>;
}
