import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/components/ui/query-state";
import { invalidateOperationalTruth } from "@/lib/invalidateOperationalTruth";
import { looseSupabase } from "@/lib/looseSupabase";

type Candidate = { agent_id: string; display_name: string };
type PendingShare = { deal_id: string; writer_name: string; carrier_name: string | null; product: string | null; sale_date: string | null; partner_percent: number | null };

export function AddPostedDealPartner({ dealId, writerId }: { dealId: string; writerId: string }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [partner, setPartner] = useState<Candidate | null>(null);
  const [share, setShare] = useState("");
  const [partnerPortal, setPartnerPortal] = useState(false);
  const splitKey = ["posted-deal-partner", writerId, dealId];
  const split = useQuery({
    queryKey: splitKey,
    queryFn: async () => {
      const { data, error } = await looseSupabase.from<{partner_posted_at: string | null}>("deal_comp_splits")
        .select("partner_posted_at").eq("deal_id", dealId).eq("posting_agent_id", writerId).maybeSingle();
      if (error) throw error;
      return data;
    },
  });
  const matches = useQuery({
    queryKey: ["deal-split-partners", writerId, search.trim()],
    enabled: open && !partner && search.trim().length >= 2,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<Candidate[]>("deal_split_partner_candidates", { p_agent_id: writerId, p_search: search.trim() });
      if (error) throw error;
      return data ?? [];
    },
  });
  const attach = useMutation({
    mutationFn: async () => {
      if (!partner) throw new Error("Choose a split partner.");
      const { data, error } = await looseSupabase.rpc<string>("attach_posted_deal_partner", {
        p_deal_id: dealId, p_partner_id: partner.agent_id,
        p_writer_share: share ? Number(share) : null, p_used_partner_portal: partnerPortal,
      });
      if (error) throw error;
      if (data !== dealId) throw new Error("Galaxy could not confirm the split. Check the deal before retrying.");
    },
    onSuccess: () => {
      toast.success("Partner added. They can post their share from Post a Deal.");
      queryClient.setQueryData(splitKey, { partner_posted_at: null });
      invalidateOperationalTruth(queryClient);
    },
  });
  if (split.isPending) return <p role="status" className="text-sm">Checking split…</p>;
  if (split.isError) return <p role="alert" className="text-sm">Could not load the split. <button type="button" className="underline" onClick={() => void split.refetch()}>Retry</button></p>;
  if (split.data) return <p className="text-sm">{split.data.partner_posted_at ? "Partner posted their share." : "Split saved. Waiting for the partner to post their share."}</p>;
  if (!open) return <Button type="button" variant="outline" onClick={() => setOpen(true)}>Add split partner</Button>;
  return (
    <form className="max-w-md space-y-3 rounded-lg border p-3 text-sm" onSubmit={event => { event.preventDefault(); if (!attach.isPending && partner) attach.mutate(); }}>
      <p className="font-semibold">Add a split to this posted deal</p>
      {partner ? <p>{partner.display_name} <button type="button" disabled={attach.isPending} className="ml-2 underline" onClick={() => setPartner(null)}>Change partner</button></p>
        : <><label className="block">Find split partner<Input value={search} onChange={e => setSearch(e.target.value)} placeholder="Agent’s name" /></label>
          {matches.isFetching && <p role="status">Searching…</p>}
          {matches.isError && <p role="alert">Could not load partners. <button type="button" className="underline" onClick={() => void matches.refetch()}>Retry</button></p>}
          {matches.isSuccess && !matches.data.length && <p>No eligible partner found.</p>}
          {matches.data?.map(agent => <Button type="button" key={agent.agent_id} variant="outline" onClick={() => setPartner(agent)}>{agent.display_name}</Button>)}</>}
      <label className="block">Your agreed production share (%)<Input type="number" min="0.01" max="99.99" step="0.01" value={share} onChange={e => setShare(e.target.value)} placeholder="Leave blank if pending" /></label>
      <label className="flex items-center gap-2"><input type="checkbox" checked={partnerPortal} onChange={e => setPartnerPortal(e.target.checked)} />The application went through my partner’s carrier portal</label>
      {attach.isError && <p role="alert" className="text-destructive">{errorMessage(attach.error)}</p>}
      <div className="flex gap-2"><Button type="submit" disabled={!partner || attach.isPending}>{attach.isPending ? "Saving…" : "Save split partner"}</Button>
        <Button type="button" variant="ghost" disabled={attach.isPending} onClick={() => setOpen(false)}>Cancel</Button></div>
    </form>
  );
}

export function PendingSharedDeals({ userId, onPosted }: { userId: string; onPosted?: () => void }) {
  const queryClient = useQueryClient();
  const listKey = ["pending-shared-deals", userId];
  const list = useQuery({
    queryKey: listKey,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<PendingShare[]>("my_pending_shared_deals");
      if (error) throw error;
      if (!Array.isArray(data)) throw new Error("Galaxy could not read your shared deals.");
      return data;
    },
  });
  const post = useMutation({
    mutationFn: async (dealId: string) => {
      const { data, error } = await looseSupabase.rpc<string>("post_my_shared_deal", { p_deal_id: dealId });
      if (error) throw error;
      if (data !== dealId) throw new Error("Galaxy could not confirm your shared post. Retry to check its receipt.");
      return dealId;
    },
    onSuccess: (dealId) => {
      queryClient.setQueryData<PendingShare[]>(listKey, old => old?.filter(row => row.deal_id !== dealId));
      invalidateOperationalTruth(queryClient);
      toast.success("Your share was posted on the original deal.");
      onPosted?.();
    },
  });
  if (list.isError) return <p role="alert" className="text-sm">Could not load shared deals. <button type="button" className="underline" onClick={() => void list.refetch()}>Retry</button></p>;
  if (!list.data?.length) return null;
  return <section aria-label="Shared deals to post" className="space-y-2 rounded-lg border border-primary/30 p-3 text-sm">
    <h3 className="font-semibold">Shared deals to post</h3>
    {list.data.map(row => <div key={row.deal_id} className="flex flex-wrap items-center justify-between gap-3 border-t py-2">
      <div><p className="font-medium">{row.writer_name} · {row.carrier_name || "Carrier unavailable"}</p>
        <p>{[row.product, row.sale_date, "Ref " + row.deal_id.slice(-8)].filter(Boolean).join(" · ")}</p>
        <p>{row.partner_percent == null ? "Production percentage pending" : `Your production share: ${row.partner_percent}%`}</p></div>
      <Button type="button" disabled={post.isPending} onClick={() => post.mutate(row.deal_id)}>Post my share</Button>
    </div>)}
    {post.isError && <p role="alert" className="text-destructive">{errorMessage(post.error)}</p>}
  </section>;
}
