import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { ownerRpc } from "./galaxySeats";

type Proof = { deals: number; minimum: number; overridden: boolean; proven: boolean };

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
    if (error && "code" in error && error.code === "42501" && enabled === undefined) return null;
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
  if (!rule || (rule.proven && !rule.overridden)) return null;
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-md border p-3 text-sm">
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
