import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { ownerRpc } from "./galaxySeats";

type Proof = { unresolved?: boolean; deals: number; minimum: number; overridden: boolean; proven: boolean };

function useOwnerLogin() {
  const { user } = useAuth();
  const { isPreviewing } = useRolePreview();
  return isPreviewing ? undefined : user?.id;
}

export function PremiumLeadRule({ userId }: { userId: string }) {
  const owner = useOwnerLogin();
  const cache = useQueryClient();
  const queryKey = ["lead-proof", owner, userId];
  const read = async (enabled?: boolean) => {
    const { data, error } = await ownerRpc("owner_lead_proof", { p_user: userId, p_enabled: enabled ?? null });
    if (error && "code" in error && (error.code === "42501" || error.code === "PGRST202") && enabled === undefined) return null;
    if (error || !data) throw new Error("Could not confirm the policyholder setting.");
    return data as Proof;
  };
  const proof = useQuery({ queryKey, queryFn: () => read(), enabled: !!owner, retry: false, gcTime: 0 });
  const change = useMutation({
    mutationFn: (enabled: boolean) => read(enabled),
    onSuccess: (data) => cache.setQueryData(queryKey, data),
    onError: () => { void proof.refetch(); },
  });
  if (!owner || (!proof.data && !proof.isError)) return null;
  if (proof.isError) return <Button variant="outline" onClick={() => void proof.refetch()}>Retry policyholder setting</Button>;
  const rule = proof.data;
  if (rule?.unresolved) return <p role="status" className="text-sm">Check which agent owns this login. Packs stay unchanged until the login is linked.</p>;
  if (!rule || (rule.proven && !rule.overridden)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm text-card-foreground">
      <p className="min-w-0 flex-1 basis-48">
        {rule.overridden ? "Treated as proven for premium policyholders."
          : `New agent: premium policyholders are held until ${rule.minimum} deals. ${rule.minimum - rule.deals} to go.`}
      </p>
      <Button type="button" variant="outline" className="min-h-11" disabled={change.isPending}
        onClick={() => change.mutate(!rule.overridden)}>
        {change.isPending ? "Saving…" : rule.overridden ? "Undo override" : "Treat as proven"}
      </Button>
      {change.isError && <span role="alert">Could not confirm the change. Check the setting again.</span>}
    </div>
  );
}

type Gap = {
  agent_id: string;
  agent_name: string;
  callable: number;
  stock: number;
  reason: string;
  action: string;
  can_refill: boolean;
  opens_at: string | null;
  waiting: boolean;
};

export function LeadGapPanel() {
  const owner = useOwnerLogin();
  const cache = useQueryClient();
  const queryKey = ["owner-lead-gap", owner];
  const gaps = useQuery({
    queryKey,
    enabled: !!owner,
    gcTime: 0,
    staleTime: 15_000,
    retry: false,
    queryFn: async (): Promise<Gap[] | null> => {
      const { data, error } = await ownerRpc("owner_lead_gap");
      if (error && "code" in error && (error.code === "42501" || error.code === "PGRST202")) return null;
      if (error || !Array.isArray(data)) throw new Error("Could not check lead counts.");
      return data as Gap[];
    },
  });
  const refill = useMutation({
    mutationFn: async (agentId: string) => {
      const { data, error } = await ownerRpc("owner_refill_lead_gap", { p_agent: agentId });
      if (error || typeof data !== "number") throw new Error("Could not confirm the refill.");
      return data;
    },
    onSettled: async () => {
      await Promise.all([queryKey, ["lead-drop-roster"], ["lead-bundles-recent"], ["lead-pool"]]
        .map((key) => cache.invalidateQueries({ queryKey: key })));
    },
  });
  if (!owner || (!gaps.isError && !gaps.data?.length)) return null;
  const waiting = gaps.data?.filter((row) => row.waiting) ?? [];
  return (
    <section className="lm-card space-y-2 rounded-lg border p-3 text-card-foreground" aria-labelledby="lead-gaps-title">
      <h2 id="lead-gaps-title" className="font-semibold">No leads right now</h2>
      {gaps.isError ? (
        <Button variant="outline" className="min-h-11" onClick={() => void gaps.refetch()}>Retry lead counts</Button>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">Fewer than 20 leads open for calls. Licensed sellers receive leads in their states. Unlicensed sellers get their home state first, then nationwide.</p>
          <ul className="divide-y">
            {gaps.data?.filter((row) => !row.waiting).map((row) => (
              <li key={row.agent_id} className="flex flex-wrap items-center gap-2 py-3 text-sm">
                <div className="min-w-0 flex-1 basis-56 break-words">
                  <strong>{row.agent_name}</strong> · {row.callable} callable now · {row.stock} in their states
                  <p>{row.reason} {!row.can_refill && row.action}</p>
                </div>
                {row.can_refill && (
                  <Button className="min-h-11" disabled={refill.isPending || gaps.isFetching}
                    aria-label={`${row.action} for ${row.agent_name}`} onClick={() => refill.mutate(row.agent_id)}>
                    {refill.isPending && refill.variables === row.agent_id ? "Checking…" : row.action}
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {waiting.length > 0 && (
            <details>
              <summary className="lm-disclosure">Waiting for calling hours ({waiting.length})</summary>
              <ul className="divide-y text-sm">
                {waiting.map((row) => (
                  <li key={row.agent_id} className="break-words py-2">
                    <strong>{row.agent_name}</strong> · {row.callable} callable now · {row.stock} in their states
                    <p>{row.action} {row.opens_at && `Next opening ${new Date(row.opens_at).toLocaleString("en-US", {
                      timeZone: "America/Phoenix", weekday: "short", hour: "numeric", minute: "2-digit",
                    })} Phoenix time.`}</p>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      {refill.isError && <p role="alert">Could not confirm the refill. Check the updated count before retrying.</p>}
      {refill.isSuccess && <p role="status">{refill.data ? `${refill.data} leads added.` : "No new matches. Check the updated reason."}</p>}
    </section>
  );
}
