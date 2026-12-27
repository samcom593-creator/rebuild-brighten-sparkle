import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import "@/styles/galaxy-dialer-more.css";

type Request = { id: string; name: string; action: string; off_reason: string | null; created_at: string };
const key = ["galaxy-dialer", "seat-requests"];
async function requests(id?: string) {
  const { data, error } = await (supabase as unknown as {
    rpc(name: string, args: {p_request: string | null}): Promise<{data: unknown; error: unknown}>;
  }).rpc("galaxy_seat_requests", { p_request: id ?? null });
  if (error || (id ? !(data as {ok?: boolean})?.ok : !Array.isArray(data))) throw new Error("Seat check failed");
  return data as Request[];
}

export function GalaxySeatRequests({ ownerId }: {ownerId: string}) {
  const client = useQueryClient();
  const list = useQuery({queryKey: [...key, ownerId], queryFn: () => requests(), refetchInterval: 30_000, retry: 1});
  const approve = useMutation({mutationFn: requests, onSettled: () => client.invalidateQueries({queryKey: ["galaxy-dialer"]})});
  if (list.isError) return (
    <div className="gsr-alert" role="status">
      <span>Dialer requests did not load here.</span>
      <Link className="gsr-alert__link" to="/dashboard/help?tab=desk">Review requests in Support Desk</Link>
    </div>
  );
  if (!list.data?.length) return null;
  const rows = [...list.data].sort((a,b) => Number(b.action === "Enable") - Number(a.action === "Enable"));
  return <details className="rounded-xl border border-white/25 bg-black/50 p-3 text-base text-white">
    <summary className="cursor-pointer font-bold">Dialer requests ({rows.length}) · {rows.filter(r => r.action === "Enable").length} ready to approve</summary>
    <p className="py-2">Approval turns on the seat, resets the sales streak and waives any unpaid dues for this week.</p>
    {approve.isError && <p role="alert">Approval failed. Check the seat in Team and leads.</p>}
    {approve.isSuccess && <p role="status">Seat verified and request resolved.</p>}
    <ul className="max-h-[42vh] divide-y divide-white/20 overflow-y-auto">
      {rows.map(r => <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
        <div><strong>{r.name}</strong><p>{new Date(r.created_at).toLocaleDateString()} · {r.off_reason?.replaceAll("_"," ") || r.action}</p></div>
        {["Enable","Already enabled"].includes(r.action) ?
          <Button disabled={approve.isPending || list.isFetching} onClick={() => approve.mutate(r.id)}>{r.action === "Enable" ? "Approve seat" : "Mark resolved"}</Button>
          : <Link className="underline" to="/dashboard/help?tab=desk">{r.action} · Review</Link>}
      </li>)}
    </ul>
  </details>;
}

export function RequestGalaxySeat() {
  const ask = useMutation({mutationFn: async () => {
    const {data, error} = await supabase.rpc("apex_request_dialer_access");
    if (error || !data || typeof data !== "object" || !("request_id" in data)) throw new Error("No receipt");
  }});
  return <div>
    <Button disabled={ask.isPending || ask.isSuccess} onClick={() => ask.mutate()}>{ask.isSuccess ? "Request on file" : "Request dialer access"}</Button>
    {ask.isSuccess && <Link className="ml-2 underline" to="/dashboard/help?tab=desk">Track request</Link>}
    {ask.isError && <p role="alert">Could not confirm your request. Try Support Desk.</p>}
  </div>;
}
