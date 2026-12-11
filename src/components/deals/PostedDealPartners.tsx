import { useState } from "react";
import { Link } from "react-router-dom";
import { useConfirm } from "@/hooks/useConfirm";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { errorMessage } from "@/components/ui/query-state";
import { invalidateOperationalTruth } from "@/lib/invalidateOperationalTruth";
import { looseSupabase } from "@/lib/looseSupabase";

type Candidate = { agent_id: string; display_name: string };
type PendingShare = { deal_id: string; writer_name: string; carrier_name: string | null; product: string | null; sale_date: string | null; partner_percent: number | null };

type Split = {
  deal_id: string; viewer_role: "writer" | "partner" | "manager"; writer_name: string;
  partner_agent_id: string; partner_name: string; partner_initiated: boolean; used_partner_portal?: boolean;
  partner_posted_at: string | null; writer_share_percent: number | null;
  partner_proposed_share_percent: number | null; client_name: string | null; policy_number: string | null;
  /** Galaxy matched the partner's post to this deal and split it without the writer. */
  auto_shared?: boolean; matched_on?: string | null;
};

const otherShare = (percent: number) => Math.round(10000 - percent * 100) / 100;

function usePostedSplit(dealId: string, viewerId: string) {
  return useQuery({
    queryKey: ["posted-deal-partner", viewerId, dealId],
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<Split[]>("posted_deal_split", { p_deal_id: dealId });
      if (error) throw error;
      if (!Array.isArray(data) || data.length > 1 || (data[0] && data[0].deal_id !== dealId)) {
        throw new Error("Could not verify the split on this policy.");
      }
      return data[0] ?? null;
    },
  });
}

function SplitReadError({ retry }: { retry: () => void }) {
  return <p role="alert" className="text-sm">Could not load the split. <button type="button" className="underline" onClick={retry}>Retry</button></p>;
}

export function SharedDealDetails({ dealId, viewerId, status }: { dealId: string; viewerId: string; status: string }) {
  const split = usePostedSplit(dealId, viewerId);
  if (split.isPending) return <p role="status" className="text-sm">Checking split…</p>;
  if (split.isError) return <SplitReadError retry={() => void split.refetch()} />;
  if (!split.data || split.data.viewer_role !== "partner") return <p className="text-sm">No shared deal is available.</p>;
  const row = split.data;
  return <section aria-label="Partner’s share" className="space-y-1 text-sm">
    <p className="font-semibold">Shared with {row.writer_name}</p>
    {row.client_name && <p>Insured: {row.client_name}</p>}
    {row.policy_number && <p>Policy number: {row.policy_number}</p>}
    <p>Recorded book status: {status}</p>
    <Link className="inline-block underline" to="/dashboard#deal-carrier-status">Check carrier status on your dashboard</Link>
    <p>Your share: {row.writer_share_percent == null ? `pending until ${row.writer_name} confirms` : `${otherShare(row.writer_share_percent)}%`}</p>
    {row.auto_shared && <p>Galaxy matched your post to this deal. {row.writer_name} can adjust the split.</p>}
  </section>;
}

function WriterSplit({ row }: { row: Split }) {
  const queryClient = useQueryClient();
  const askConfirm = useConfirm();
  const adjustable = row.writer_share_percent == null || row.auto_shared === true;
  const [share, setShare] = useState(row.auto_shared && row.writer_share_percent != null ? String(row.writer_share_percent)
    : row.partner_proposed_share_percent == null ? "" : String(otherShare(row.partner_proposed_share_percent)));
  const change = useMutation({
    mutationFn: async (action: "confirm" | "remove") => {
      const result = action === "remove"
        ? await looseSupabase.rpc<string>("remove_partner_claim", { p_deal_id: row.deal_id })
        : await looseSupabase.rpc<string>("attach_posted_deal_partner", {
          p_deal_id: row.deal_id, p_partner_id: row.partner_agent_id, p_writer_share: Number(share), p_used_partner_portal: row.used_partner_portal ?? false,
        });
      if (result.error) throw result.error;
      if (result.data !== row.deal_id) throw new Error("The split update could not be confirmed. Refresh to check the policy.");
    },
    onSuccess: () => invalidateOperationalTruth(queryClient),
  });
  const remove = async () => {
    if (await askConfirm({ title: "Remove this assist?", description: `${row.partner_name} will be removed from this deal. Your original policy stays on your book.`, confirmText: "Remove assist", tone: "danger" })) {
      change.mutate("remove");
    }
  };
  return <section className="max-w-md space-y-2 text-sm" aria-label="Production split">
    <p className="font-semibold">Shared with {row.partner_name}</p>
    <p>{row.partner_posted_at ? "Partner posted their share." : "Split saved. Waiting for the partner to post their share."}</p>
    {row.writer_share_percent != null && <p>You {row.writer_share_percent}% · {row.partner_name} {otherShare(row.writer_share_percent)}%</p>}
    {adjustable && <>
      {row.auto_shared
        ? <p>Galaxy shared this deal because {row.partner_name}’s post matched yours{row.matched_on ? ` on ${row.matched_on}` : ""}. Set the split you agreed on, or remove them if they were not on this sale.</p>
        : <p className="font-medium">Production split pending</p>}
      {row.partner_proposed_share_percent != null && <p>{row.partner_name} proposed {row.partner_proposed_share_percent}% for themselves.</p>}
      <form className="space-y-2" onSubmit={e => { e.preventDefault(); if (!change.isPending) change.mutate("confirm"); }}>
        <label className="block">Your production share (%)<Input required type="number" min="0.01" max="99.99" step="0.01" value={share} onChange={e => setShare(e.target.value)} /></label>
        <Button type="submit" disabled={change.isPending || !share}>{row.auto_shared ? "Save split" : "Confirm split"}</Button>
      </form>
      {row.partner_initiated && <Button type="button" variant="ghost" disabled={change.isPending} onClick={() => void remove()}>This agent was not on this sale</Button>}
      {change.isError && <p role="alert">{errorMessage(change.error)}</p>}
    </>}
  </section>;
}

export function AddPostedDealPartner({ dealId, writerId, defaultOpen = false }: { dealId: string; writerId: string; defaultOpen?: boolean }) {
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(defaultOpen);
  const [search, setSearch] = useState("");
  const [partner, setPartner] = useState<Candidate | null>(null);
  const [share, setShare] = useState("");
  const [partnerPortal, setPartnerPortal] = useState(false);
  const split = usePostedSplit(dealId, writerId);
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
      toast.success("Share deal added. Your partner can post their share from Post a Deal.");
      setOpen(false);
      invalidateOperationalTruth(queryClient);
    },
  });
  if (split.isPending) return <p role="status" className="text-sm">Checking split…</p>;
  if (split.isError) return <SplitReadError retry={() => void split.refetch()} />;
  if (split.data) return split.data.viewer_role === "writer"
    ? <WriterSplit key={split.data.partner_agent_id} row={split.data} /> : null;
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
