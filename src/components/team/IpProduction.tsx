import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import {
  IP_GROUP_LABELS, IP_REST, parseIpProduction,
  type IpGroupKey, type IpProductionPayload, type IpWindow,
} from "@/lib/ipProduction";

const usd = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const shortDay = (value: string | null) => value
  ? new Date(`${value.slice(0, 10)}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })
  : "not yet";
const dealWord = (n: number) => `${n.toLocaleString()} ${n === 1 ? "deal" : "deals"}`;
const BAR: Record<IpGroupKey, string> = {
  ip: "bg-emerald-500", pending: "bg-emerald-500/40", at_risk: "bg-red-500/50", fell_off: "bg-red-500/50",
  none: "bg-red-500", unreadable: "bg-transparent", unclear: "bg-transparent", waiting: "bg-transparent",
};
const refused = (error: unknown) => {
  const e = error as { code?: string; message?: string } | null;
  return e?.code === "42501" || /not allowed/i.test(e?.message ?? "");
};

function WindowBlock({ title, testId, window: w }: { title: string; testId: string; window: IpWindow }) {
  const ip = w.groups.ip;
  const heading = <p className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{title}</p>;
  if (w.posted.deals === 0) {
    return <div data-testid={testId} className="min-w-0 space-y-1">{heading}<p className="text-sm text-muted-foreground">No deals posted.</p></div>;
  }
  const rest = IP_REST.filter(key => w.groups[key].deals > 0);
  return (
    <div data-testid={testId} className="min-w-0 space-y-2">
      {heading}
      <p data-testid={`${testId}-ip`} className="text-3xl font-bold tabular-nums text-emerald-400">{usd(ip.ap)}</p>
      <p className="text-sm text-foreground">
        {ip.deals.toLocaleString()} of {dealWord(w.posted.deals)} posted {ip.deals === 1 ? "is" : "are"} issued and in force. Posted {usd(w.posted.ap)}.
      </p>
      <div className="flex h-2 w-full overflow-hidden rounded-full ring-1 ring-inset ring-primary/40" role="img"
        aria-label={`${ip.deals} of ${w.posted.deals} posted deals are issued and in force`}>
        {(["ip", ...IP_REST] as IpGroupKey[]).map(key => w.groups[key].deals > 0
          ? <span key={key} className={BAR[key]} style={{ width: `${(w.groups[key].deals / w.posted.deals) * 100}%` }} />
          : null)}
      </div>
      {rest.length > 0 && (
        <ul className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs">
          {rest.map(key => (
            <li key={key} data-testid={`${testId}-${key}`} className={key === "none" ? "font-semibold text-red-400" : "text-muted-foreground"}>
              {IP_GROUP_LABELS[key]}: {w.groups[key].deals.toLocaleString()} · {usd(w.groups[key].ap)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The agent's real production, first thing on their profile: what a carrier's own
 * record shows issued and in force, against what they posted.
 */
export function IpProduction({ agentId, className }: { agentId: string; className?: string }) {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ["agent-ip-production", agentId, user?.id], enabled: Boolean(agentId && user?.id), staleTime: 120_000, retry: false,
    queryFn: async (): Promise<IpProductionPayload> => {
      const { data, error } = await supabase.rpc("agent_ip_production" as never, { p_agent_id: agentId } as never);
      if (error) throw error;
      return parseIpProduction(data);
    },
  });
  if (!agentId || !user?.id || refused(query.error)) return null;
  const data = query.data;
  const pricedFromPost = data ? data.y1.groups.ip.postedPremiumDeals : 0;
  return (
    <section aria-label="IP production" data-testid="ip-production"
      className={cn("space-y-3 rounded-2xl border border-primary/40 bg-card p-4 animate-in fade-in slide-in-from-bottom-2 duration-500 motion-reduce:animate-none", className)}>
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-bold uppercase tracking-wider text-primary">IP production</h3>
        <p className="text-xs text-muted-foreground">Issued and in force on the carrier's own record</p>
      </header>
      {query.isLoading ? <p className="text-sm text-muted-foreground">Reading the carrier records…</p>
        : !data ? <p className="text-sm text-muted-foreground">IP production could not be read. Open the profile again to retry.</p>
        : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <WindowBlock title="Last 30 days" testId="ip-d30" window={data.d30} />
              <WindowBlock title="Last 12 months" testId="ip-y1" window={data.y1} />
            </div>
            <p data-testid="ip-sources" className="text-xs text-muted-foreground">
              {data.carriersRead.length > 0
                ? `Carrier records last read: ${data.carriersRead.map(c => `${c.carrier} ${shortDay(c.lastSeenOn)}`).join(", ")}.`
                : "No carrier record has been read yet."}
              {pricedFromPost > 0 ? ` ${pricedFromPost.toLocaleString()} in-force ${pricedFromPost === 1 ? "policy uses" : "policies use"} the posted premium, since the carrier gives none.` : ""}
            </p>
          </>
        )}
    </section>
  );
}
