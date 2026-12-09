import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { QueryState } from "@/components/ui/query-state";
import { cn } from "@/lib/utils";
import { formatTimeAgo } from "@/lib/dateUtils";
import { Scale, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";

/**
 * Leads against sales (Sam, 2026-12-08). The holder board counts a lead as sold only when the agent
 * marks it on the lead, which almost nobody does, so everyone read as zero sales. This reads posted
 * deals instead (lead_scoreboard) and says in words who is wasting leads and who is sitting on them.
 *
 * The rule runs on the server every ten minutes: 200 leads worked since the last sale from our leads
 * with no sale takes every lead back. A sale from our leads protects for three days. Owners and the
 * lead desk are exempt.
 *
 * Outside leads (Sam, 2026-12-08: "People are posting deals ... using Penguin leads ... make sure we
 * notice"). A deal names no vendor, so the server matches each sold client to our leads by phone and
 * name. A sale with no match came from somewhere else: it is counted apart, it does not restart the
 * rule's count, and someone who holds our leads while most of their sales are outside is flagged.
 */

type RpcResult = PromiseLike<{ data: unknown; error: { message: string } | null }>;
// MUST stay .bind(supabase): a bare `supabase.rpc as ...` detaches the method and every call throws.
const rpc = supabase.rpc.bind(supabase) as unknown as (fn: string, args?: Record<string, unknown>) => RpcResult;

export type LeadScore = {
  user_id: string;
  name: string;
  handed: number;
  live: number;
  unworked: number;
  worked: number;
  stale_unworked: number;
  /** Every posted deal since their first lead. */
  sales: number;
  /** Posted deals whose client was one of our leads; `sales_pack` of them were in a pack we handed this agent. */
  sales_ours?: number;
  sales_pack?: number;
  /** Posted deals whose client matches no lead of ours. */
  sales_outside?: number;
  /** The last sale that came from our leads. */
  last_sale_at: string | null;
  worked_since: number;
  leads_per_sale: number | null;
  last_removed_at: string | null;
  last_removed_kind: "owner" | "rule" | null;
  last_removed_reason: string | null;
  exempt: boolean;
  waste_limit: number;
  verdict: "waste" | "outside" | "close" | "not_working" | "removed" | "ok" | "none";
};

const VERDICT: Record<LeadScore["verdict"], { label: string; tone: string }> = {
  waste: { label: "Waste of leads", tone: "border-red-500/50 bg-red-500/15 text-red-300" },
  outside: { label: "Selling outside leads", tone: "border-red-500/50 bg-red-500/15 text-red-300" },
  close: { label: "Close to the limit", tone: "border-amber-500/40 bg-amber-500/10 text-amber-300" },
  not_working: { label: "Not working their leads", tone: "border-amber-500/40 bg-amber-500/10 text-amber-300" },
  removed: { label: "Leads removed", tone: "border-red-500/40 bg-transparent text-red-300" },
  ok: { label: "On track", tone: "border-green-500/40 bg-green-500/10 text-green-300" },
  none: { label: "Holds no leads", tone: "border-border bg-transparent text-muted-foreground" },
};
const FLAGGED = new Set<LeadScore["verdict"]>(["waste", "outside", "close", "not_working", "removed"]);
const n = (value: number) => value.toLocaleString();

const oursOf = (s: Pick<LeadScore, "sales" | "sales_ours">) => s.sales_ours ?? s.sales;
const outsideOf = (s: Pick<LeadScore, "sales_outside">) => s.sales_outside ?? 0;

/** "2 sales from our leads, one per 1,376 leads" or "no sales from our leads". */
function salesLine(s: Pick<LeadScore, "sales" | "sales_ours" | "leads_per_sale">): string {
  const ours = oursOf(s);
  if (ours <= 0) return "no sales from our leads";
  const per = s.leads_per_sale ? `, one per ${n(s.leads_per_sale)} leads` : "";
  return `${n(ours)} sale${ours === 1 ? "" : "s"} from our leads${per}`;
}

export function LeadScoreboard({ onChange }: { onChange?: () => void }) {
  const queryClient = useQueryClient();
  const q = useQuery<LeadScore[]>({
    queryKey: ["lead-scoreboard"],
    queryFn: async () => {
      const { data, error } = await rpc("lead_scoreboard");
      if (error) throw error;
      return (data as LeadScore[]) ?? [];
    },
    staleTime: 30_000,
  });
  const [everyone, setEveryone] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const rows = q.data ?? [];
  const flagged = rows.filter((s) => FLAGGED.has(s.verdict));
  const shown = everyone ? rows : flagged;
  const limit = rows[0]?.waste_limit ?? 200;
  const holders = rows.filter((s) => s.live > 0);
  const oursTotal = holders.reduce((sum, s) => sum + oursOf(s), 0);
  const outsideTotal = holders.reduce((sum, s) => sum + outsideOf(s), 0);

  async function removeAll(s: LeadScore) {
    setBusy(s.user_id);
    try {
      const { data, error } = await rpc("lead_remove_all", { p_user: s.user_id, p_reason: null });
      if (error) throw new Error(error.message);
      const back = (data as { leads_returned: number }).leads_returned;
      toast.success(`Took all ${n(back)} lead${back === 1 ? "" : "s"} back from ${s.name}. They are in the pool again.`);
      void queryClient.invalidateQueries({ queryKey: ["lead-scoreboard"] });
      void queryClient.invalidateQueries({ queryKey: ["lead-holders"] });
      onChange?.();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not go through");
    } finally {
      setBusy(null);
      setConfirming(null);
    }
  }

  return (
    <Card data-testid="lead-scoreboard">
      <CardHeader className="pb-3">
        <CardTitle className="flex flex-wrap items-center justify-between gap-2 text-base">
          <span className="flex items-center gap-2"><Scale className="h-4 w-4 text-primary" /> Leads against sales</span>
          {rows.length > 0 && (
            <Button type="button" size="sm" variant="outline" onClick={() => setEveryone((v) => !v)}>
              {everyone ? "Only people who need a look" : `Show everyone (${rows.length})`}
            </Button>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {q.isError ? (
          <QueryState status="error" label="leads against sales" error={q.error} onRetry={() => void q.refetch()} compact />
        ) : q.isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Sales here are posted deals, matched to our leads by the client's phone and name. Anyone who works {n(limit)} of
              our leads after their last sale from them without another loses every lead automatically. A sale from our
              leads protects for three days. A sale from outside leads does not count.
            </p>
            {outsideTotal > 0 && (
              <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-200" data-testid="outside-summary">
                People holding our leads have posted {n(outsideTotal)} sale{outsideTotal === 1 ? "" : "s"} from outside leads
                and {n(oursTotal)} from ours since they got them.
              </p>
            )}
            {shown.length === 0 && <p className="text-sm text-muted-foreground">Nobody needs a look right now.</p>}
            {shown.map((s) => {
              const verdict = VERDICT[s.verdict];
              const since = s.last_sale_at ? `since their last sale from our leads ${formatTimeAgo(s.last_sale_at)}` : "and has never sold one of our leads";
              const outside = outsideOf(s);
              return (
                <div key={s.user_id} className="space-y-1.5 rounded-lg border border-border/50 px-3 py-2.5" data-testid="score-row">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="text-sm font-medium">{s.name}</span>
                    <Badge variant="outline" className={verdict.tone}>{verdict.label}</Badge>
                    <span className={cn("text-sm tabular-nums", oursOf(s) > 0 ? "text-foreground" : "font-semibold text-red-300")}>
                      {n(s.handed)} leads, {salesLine(s)}
                    </span>
                    {outside > 0 && (
                      <span className="text-sm font-semibold tabular-nums text-red-300">{n(outside)} from outside leads</span>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-muted-foreground">
                    {s.verdict === "removed" ? (
                      <span>
                        {s.last_removed_kind === "rule" ? "Removed by the rule" : "Removed by you"}
                        {s.last_removed_at ? ` ${formatTimeAgo(s.last_removed_at)}` : ""}
                        {s.last_removed_reason ? `: ${s.last_removed_reason}` : ""}
                      </span>
                    ) : (
                      <>
                        <span className={cn(s.worked_since >= limit && "text-red-300")}>
                          worked {n(s.worked_since)} of {n(limit)} {since}
                        </span>
                        <span>holds {n(s.live)}, {n(s.unworked)} untouched</span>
                        {s.stale_unworked > 0 && <span className="text-amber-400">{n(s.stale_unworked)} untouched for 3 days or more</span>}
                        {s.exempt && <span>exempt from the rule</span>}
                      </>
                    )}
                  </div>
                  {s.live > 0 && !s.exempt && (
                    <div className="flex flex-wrap items-center gap-2">
                      {confirming === s.user_id ? (
                        <>
                          <Button type="button" size="sm" variant="destructive" disabled={busy !== null} onClick={() => void removeAll(s)}>
                            {busy === s.user_id ? "Removing…" : `Yes, remove all ${n(s.live)}`}
                          </Button>
                          <Button type="button" size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirming(null)}>Cancel</Button>
                        </>
                      ) : (
                        <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => setConfirming(s.user_id)}>
                          <Trash2 className="mr-1 h-3.5 w-3.5" /> Remove all {n(s.live)} leads
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}
      </CardContent>
    </Card>
  );
}
