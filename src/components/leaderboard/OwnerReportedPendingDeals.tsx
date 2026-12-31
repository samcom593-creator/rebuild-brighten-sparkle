import { useQuery } from "@tanstack/react-query";
import { Clock3 } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { formatMoney } from "@/lib/leaderboardBoard";

type PendingPost = { post_id: string; producer_name: string; reported_ap: number; reported_on: string };

/** The page calls this beside the board read (enabled until the board draws), so the block is there from the first draw. */
export function useOwnerReportedPendingDeals(start: string | undefined, end: string | undefined, enabled = true) {
  const { user } = useAuth();
  return useQuery({
    queryKey: ["leaderboard", "owner-reported-pending", user?.id, start, end],
    enabled: enabled && !!user?.id && !!start && !!end,
    staleTime: 15_000,
    refetchInterval: 30_000,
    queryFn: async (): Promise<PendingPost[]> => {
      const { data, error } = await looseSupabase.rpc("leaderboard_owner_reported_pending_deals", { p_start: start, p_end: end });
      if (error) throw error;
      return (Array.isArray(data) ? data : []).flatMap((row) => {
        const v = row as Record<string, unknown>;
        const ap = Number(v.reported_ap);
        return typeof v.post_id === "string" && typeof v.producer_name === "string" && typeof v.reported_on === "string" && Number.isFinite(ap) && ap > 0
          ? [{ post_id: v.post_id, producer_name: v.producer_name, reported_ap: ap, reported_on: v.reported_on }]
          : [];
      });
    },
  });
}

/** Published owner reports are intentionally separate from ranks, totals and pay. */
export function OwnerReportedPendingDeals({ start, end }: { start: string; end: string }) {
  const query = useOwnerReportedPendingDeals(start, end);
  if (!query.data?.length) return null;
  return (
    <section aria-label="Owner-reported pending deals" className="rounded-xl border border-tone-gold/35 bg-card px-4 py-3">
      <div className="flex items-center gap-2 font-semibold text-foreground"><Clock3 className="size-4 text-tone-gold" aria-hidden="true" />Pending carrier confirmation</div>
      <p className="mt-1 text-sm text-muted-foreground">Owner-reported deal posts. Not included in verified ranks, production totals, or pay.</p>
      <ul className="mt-3 divide-y divide-border">
        {query.data.map((post) => <li key={post.post_id} className="flex items-center justify-between gap-3 py-2.5">
          <div className="min-w-0"><p className="truncate font-semibold text-foreground">{post.producer_name}</p><p className="text-xs text-muted-foreground">Owner report · {post.reported_on}</p></div>
          <div className="shrink-0 text-right"><p className="font-semibold tabular-nums text-foreground">{formatMoney(post.reported_ap)} AP</p><p className="text-xs text-tone-gold">Pending</p></div>
        </li>)}
      </ul>
    </section>
  );
}
