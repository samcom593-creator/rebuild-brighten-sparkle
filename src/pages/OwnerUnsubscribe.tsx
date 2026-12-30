import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { looseSupabase } from "@/lib/looseSupabase";

/**
 * Owner only (Sam, 2026-12-25): the bulk senders in his mailbox, pre-ticked with the ones he has not
 * opened in 30 days, and one "Unsubscribe ticked" button.
 *
 * The website never sends anything. The button marks rows 'requested'; the Studio mail job makes the
 * sender's own one-click request (List-Unsubscribe-Post, RFC 8058) and writes the result back. A sender
 * without that header cannot be ticked and reads "no safe unsubscribe".
 */
export type BulkSender = {
  sender: string; sender_name: string | null; messages_30d: number; opened_30d: number;
  last_received_at: string | null; one_click: boolean;
  status: "listed" | "requested" | "unsubscribed" | "failed"; finished_at: string | null; result: string | null;
};

export const canRequest = (row: BulkSender) => row.one_click && (row.status === "listed" || row.status === "failed");
/** Ticked on arrival: a safe one-click sender he has not opened once in 30 days, not already tried. */
export const preTicked = (rows: BulkSender[]) =>
  rows.filter((row) => row.one_click && row.status === "listed" && row.opened_30d === 0).map((row) => row.sender);

export function senderStatus(row: BulkSender): string {
  if (row.status === "unsubscribed") return "Unsubscribed";
  if (row.status === "requested") return "Requested. The Studio sends it within 10 minutes.";
  if (!row.one_click) return "No safe unsubscribe. Stays with the archive rules.";
  if (row.status === "failed") return `Did not go through${row.result ? `: ${row.result}` : ""}. You can try again.`;
  return row.opened_30d === 0 ? "Not opened in 30 days" : `Opened ${row.opened_30d} of ${row.messages_30d}`;
}

export default function OwnerUnsubscribe() {
  const { allowed, userId } = useSamPrivateAccess();
  const client = useQueryClient();
  const key = ["owner-bulk-senders", userId];
  const list = useQuery({
    queryKey: key, enabled: allowed, gcTime: 0,
    refetchInterval: (query) => ((query.state.data as BulkSender[] | undefined)?.some((row) => row.status === "requested") ? 30_000 : false),
    queryFn: async () => {
      const { data, error } = await looseSupabase.from<BulkSender>("owner_bulk_senders")
        .select("sender,sender_name,messages_30d,opened_30d,last_received_at,one_click,status,finished_at,result")
        .order("messages_30d", { ascending: false }).order("sender", { ascending: true }).limit(500);
      if (error) throw error;
      return (data ?? []) as BulkSender[];
    },
  });
  const rows = useMemo(() => list.data ?? [], [list.data]);
  const [ticked, setTicked] = useState<Set<string> | null>(null);
  // The pre-tick happens once, on the first answer; after that the ticks are his.
  useEffect(() => { if (list.data && ticked === null) setTicked(new Set(preTicked(list.data))); }, [list.data, ticked]);
  const chosen = rows.filter((row) => canRequest(row) && ticked?.has(row.sender)).map((row) => row.sender);

  const send = useMutation({
    mutationFn: async (senders: string[]) => {
      const { data, error } = await looseSupabase.rpc("owner_unsubscribe_request", { p_senders: senders });
      if (error) throw error;
      return data as { requested?: number } | null;
    },
    onSuccess: (data) => {
      const count = Number(data?.requested ?? 0);
      toast.success(`${count} unsubscribe ${count === 1 ? "request" : "requests"} queued. The Studio sends them within 10 minutes.`);
      setTicked(new Set());
      void client.invalidateQueries({ queryKey: key });
    },
    onError: (error: Error) => toast.error(error.message || "Could not queue the unsubscribes."),
  });

  const toggle = (sender: string) => setTicked((prev) => {
    const next = new Set(prev ?? []);
    if (next.has(sender)) next.delete(sender); else next.add(sender);
    return next;
  });

  if (!allowed) return null;
  return (
    <main className="mx-auto w-full max-w-3xl space-y-4 px-4 py-6 sm:px-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold">Unsubscribe</h1>
        <p className="text-sm text-muted-foreground">
          Bulk senders in your mailbox over the last 30 days. Ticked: the ones you have not opened. Only the sender's
          own one-click unsubscribe is used, never a link from the email. An unsubscribe can't be cleanly undone.
        </p>
      </header>
      {list.isPending ? <p role="status">Loading senders…</p>
        : list.isError ? <p role="alert">Could not load the senders. <button type="button" className="font-semibold underline" onClick={() => void list.refetch()}>Retry</button></p>
        : rows.length === 0 ? <p role="status">No scan yet. The Studio mail job fills this list once a day.</p>
        : <>
          <div className="sticky top-0 z-10 flex items-center justify-between gap-3 border-b border-border bg-background py-2">
            <p className="text-sm text-muted-foreground">{chosen.length} ticked of {rows.filter(canRequest).length} you can unsubscribe from</p>
            <Button type="button" className="min-h-11" disabled={chosen.length === 0 || send.isPending} onClick={() => send.mutate(chosen)}>
              {send.isPending ? "Queuing…" : `Unsubscribe ticked (${chosen.length})`}
            </Button>
          </div>
          <ul className="divide-y divide-border">
            {rows.map((row) => {
              const open = canRequest(row);
              return (
                <li key={row.sender}>
                  <label className="flex min-h-11 items-start gap-3 py-2.5">
                    <input type="checkbox" className="mt-1 size-5 shrink-0" disabled={!open}
                      checked={open && Boolean(ticked?.has(row.sender))} onChange={() => toggle(row.sender)}
                      aria-label={`Unsubscribe from ${row.sender_name || row.sender}`} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{row.sender_name || row.sender}</span>
                      <span className="block truncate text-xs text-muted-foreground">{row.sender} · {row.messages_30d} in 30 days</span>
                      <span className="block text-xs text-muted-foreground">{senderStatus(row)}</span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </>}
    </main>
  );
}
