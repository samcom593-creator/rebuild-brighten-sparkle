import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { looseSupabase } from "@/lib/looseSupabase";
import { clientCallTime } from "@/lib/clientCallTime";
import { leadStatusLabel } from "@/lib/leadBundles";
import { dispositionLabel } from "@/lib/readymodeDispositions";
import { callBookmark } from "@/lib/callingOrder";
import { callStage, stages } from "@/lib/callStages";

const measures = ["calls","reached","quoted","sold"] as const;

export function CallRun({ actor, clock, next, current }: {actor?:string; clock:number; next?:string; current?:string}) {
  const qc = useQueryClient();
  useEffect(()=>{
    if (actor && current !== undefined) callBookmark(actor,current);
  },[actor,current]);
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
  if (!today.data) return actor ? <span className="text-sm text-muted-foreground">Today’s counts unavailable</span> : null;
  return <p className="flex flex-wrap gap-x-2 text-xs tabular-nums text-muted-foreground" aria-live="polite">
    Today {measures.map(key=><span key={key}><strong className="text-foreground">{today.data[key]}</strong> {key}</span>)}
  </p>;
}

export function CallContext({lead,clock}:{
  lead:{state:string|null; status:string; status_note:string|null; attempts:number|null; last_disposition:string|null; attrs:Record<string,unknown>|null}; clock:number;
}) {
  const zones = [...new Set([lead.attrs?.tz_west,lead.attrs?.tz_east])].filter((zone):zone is string=>typeof zone === "string");
  const time = zones.map(timeZone=>new Date(clock).toLocaleTimeString("en-US",{timeZone,hour:"numeric",minute:"2-digit"})).join(" to ")
    || clientCallTime(lead.state,new Date(clock))?.time;
  const tries = Number(lead.attrs?.dial_taps ?? 0) + (lead.attempts ?? 0);
  const result = lead.status === "new"
    ? lead.last_disposition ? dispositionLabel(lead.last_disposition) : "No result yet"
    : leadStatusLabel(lead.status);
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
    <p className="line-clamp-2 break-words text-sm" data-sentry-mask>{tries} {tries === 1 ? "try" : "tries"} · {result}{lead.status_note && " · "+lead.status_note}</p>
    {typeof lead.attrs?.next_action === "string" && lead.attrs.next_action
      ? <p className="line-clamp-2 text-sm">{lead.attrs.next_action}</p>
      : (policyDate || lead.attrs?.policy_carrier || lead.attrs?.policyholder === true) &&
      <p className="text-sm text-muted-foreground">{lead.attrs?.pos_departed_producer === true
        ? "Their original agent has left. Offer a policy review."
        : "Check whether the coverage still fits their budget."}</p>}
  </div>;
}
