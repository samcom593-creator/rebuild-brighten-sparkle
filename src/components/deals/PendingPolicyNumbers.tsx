import { useEffect, useState, useSyncExternalStore, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock3 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage, QueryState } from "@/components/ui/query-state";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import type { PendingPolicyNumber, WorkflowRpc } from "@/integrations/supabase/workflow-rpcs";
import { subscribeDemoMode, isDemoMode } from "@/lib/demoMode";
import { invalidateOperationalTruth } from "@/lib/invalidateOperationalTruth";
import { looseSupabase } from "@/lib/looseSupabase";
import { carrierPolicyNumberError, normalizePolicyNumber, sanitizePolicyInput } from "@/lib/policyNumber";

function holdLabel(deal: PendingPolicyNumber, now: number) {
  if (deal.released_at) return "Returned to POS leads";
  const minutes = Math.ceil((Date.parse(deal.release_at) - now) / 60_000);
  if (minutes <= 0) return "Seven-day hold ended";
  const hours = Math.floor(minutes / 60);
  if (hours >= 24) return `${Math.floor(hours / 24)}d ${hours % 24}h remaining`;
  return hours ? `${hours}h ${minutes % 60}m remaining` : `${minutes}m remaining`;
}

function PendingItem({ deal, now }: { deal: PendingPolicyNumber; now: number }) {
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [input, setInput] = useState("");
  const [validation, setValidation] = useState<string | null>(null);
  const save = useMutation({
    retry: false,
    mutationFn: async (number: string) => {
      const { data, error } = await (looseSupabase.rpc as unknown as WorkflowRpc)("complete_pending_policy_number", {
        p_deal_id: deal.deal_id, p_policy_number: number,
      });
      if (error) throw error;
      if (data?.dealId !== deal.deal_id || data.policyNumber !== number) {
        throw new Error("The saved number could not be confirmed. Refresh your book before retrying.");
      }
    },
    onSuccess: () => {
      toast.success("Policy number saved.");
      invalidateOperationalTruth(queryClient);
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (save.isPending || save.isSuccess) return;
    const number = normalizePolicyNumber(input);
    const message = number ? carrierPolicyNumberError(number, deal.carrier_name) : "Enter the number from the carrier.";
    setValidation(message);
    if (!message) save.mutate(number);
  };
  const deadline = new Date(deal.release_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const inputId = `pending-policy-${deal.deal_id}`;
  return (
    <li className="min-w-0 border-t border-border py-3 first:border-t-0">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0 text-sm">
          <p className="break-words font-semibold">{deal.client_name || "Client name unavailable"} · {deal.carrier_name || "Carrier unavailable"}</p>
          {save.isSuccess ? <p role="status">Policy number saved.</p> : <>
            <p className="font-medium">{holdLabel(deal, now)}</p>
            <p className="text-muted-foreground">Hold deadline <time dateTime={deal.release_at}>{deadline}</time></p>
          </>}
        </div>
        {!editing && <Button type="button" variant="outline" className="min-h-11" onClick={() => setEditing(true)}>Add policy number</Button>}
      </div>
      {editing && !save.isSuccess && (
        <form onSubmit={submit} className="mt-3 space-y-2">
          <Label htmlFor={inputId}>Carrier policy number</Label>
          <div className="flex flex-wrap gap-2">
            <Input id={inputId} autoFocus autoComplete="off" value={input} disabled={save.isPending} className="h-11 min-w-0 sm:max-w-xs"
              onChange={(event) => { setInput(sanitizePolicyInput(event.target.value)); setValidation(null); save.reset(); }} />
            <Button type="submit" className="min-h-11" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save number"}</Button>
            <Button type="button" variant="ghost" className="min-h-11" disabled={save.isPending}
              onClick={() => { setEditing(false); setValidation(null); save.reset(); }}>Cancel</Button>
          </div>
          {(validation || save.isError) && <p role="alert" className="text-sm text-destructive">{validation ?? errorMessage(save.error)}</p>}
        </form>
      )}
    </li>
  );
}

export function PendingPolicyNumbers() {
  const { user, isLoading } = useAuth();
  const { isPreviewing } = useRolePreview();
  const demo = useSyncExternalStore(subscribeDemoMode, isDemoMode, isDemoMode);
  const enabled = Boolean(user?.id) && !isLoading && !isPreviewing && !demo;
  const [now, setNow] = useState(Date.now);
  const [limit, setLimit] = useState(10);
  const query = useQuery({
    queryKey: ["pending-policy-numbers", user?.id],
    enabled,
    staleTime: 30_000,
    refetchInterval: (state) => state.state.data?.length ? 60_000 : false,
    queryFn: async () => {
      const { data, error } = await (looseSupabase.rpc as unknown as WorkflowRpc)("my_pending_policy_numbers");
      if (error) throw error;
      if (!Array.isArray(data) || data.some(row => !row?.deal_id || !Number.isFinite(Date.parse(row.release_at)))) {
        throw new Error("The pending policy deadlines could not be read.");
      }
      return data;
    },
  });

  const hasRows = Boolean(query.data?.length);
  useEffect(() => {
    if (!hasRows || !enabled) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [enabled, hasRows]);
  if (!enabled || (!hasRows && !query.isError)) return null;
  return (
    <Card id="pending-policy-numbers" aria-label="Pending policy numbers">
      <CardHeader><CardTitle className="flex items-center gap-2"><Clock3 className="size-5" aria-hidden />Pending policy numbers</CardTitle></CardHeader>
      <CardContent>
        {query.isError && <QueryState status="error" label="Pending policy numbers" error={query.error} onRetry={() => void query.refetch()} />}
        {hasRows && <>
          <ul>{query.data?.slice(0, limit).map(deal => <PendingItem key={deal.deal_id} deal={deal} now={now} />)}</ul>
          {query.data!.length > limit && <Button variant="outline" type="button" onClick={() => setLimit(count => count + 10)}>Show more pending deals</Button>}
        </>}
      </CardContent>
    </Card>
  );
}
