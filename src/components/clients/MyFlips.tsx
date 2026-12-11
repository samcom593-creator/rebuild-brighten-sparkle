import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { looseSupabase } from "@/lib/looseSupabase";

/** One flip: a client shared from the Pipeline that a licensed agent wrote (public.my_flip_referrals). */
export type FlipRow = {
  deal_id: string;
  role: "referrer" | "writer" | "owner";
  client: string | null;
  referrer_name: string;
  writer_name: string;
  carrier: string | null;
  posted_on: string;
  policy_status: string;
  bonus_usd: number | string;
  bonus_state: "owed" | "waiting" | "paid" | "none";
  paid_out_at: string | null;
};

const STATUS: Record<string, string> = {
  issued_paid: "In force with the carrier",
  pending: "Pending with the carrier",
  at_risk: "At risk",
  fell_off: "Fell off",
  unreadable: "Carrier not readable yet",
  not_on_record: "Not on the carrier's record yet",
  unclear: "Status unclear",
};
export const flipStatusLabel = (status: string) => STATUS[status] ?? "Status unclear";

export function flipBonusLabel(row: Pick<FlipRow, "bonus_usd" | "bonus_state">) {
  const usd = `$${Math.round(Number(row.bonus_usd))}`;
  if (row.bonus_state === "paid") return `${usd} paid`;
  if (row.bonus_state === "owed") return `${usd} owed`;
  if (row.bonus_state === "none") return "No bonus";
  return `${usd} once issued and paid`;
}

const postedLabel = (day: string) => {
  const date = new Date(`${day}T12:00:00`);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString(undefined, { month: "short", day: "numeric" });
};

/** Flips the signed-in agent referred or wrote. The owner sees every flip and records the $100 payout. */
export function MyFlips({ userId, className }: { userId: string; className?: string }) {
  const cache = useQueryClient();
  const owner = useSamPrivateAccess();
  const key = ["my-flip-referrals", userId];
  const flips = useQuery({
    queryKey: key,
    enabled: Boolean(userId),
    staleTime: 60_000,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<FlipRow[]>("my_flip_referrals");
      if (error) throw error;
      return data ?? [];
    },
  });
  const markPaid = useMutation({
    mutationFn: async (dealId: string) => {
      const { error } = await looseSupabase.rpc("owner_mark_flip_paid", { p_deal_id: dealId });
      if (error) throw error;
    },
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });

  if (flips.isError) return <Button variant="outline" className={className} onClick={() => void flips.refetch()}>Retry flips</Button>;
  const rows = flips.data ?? [];
  if (!rows.length) return null;
  const owed = rows.filter(r => r.bonus_state === "owed" && r.role !== "writer").reduce((sum, r) => sum + Number(r.bonus_usd), 0);

  return <section className={`rounded-lg border bg-card p-4 ${className ?? ""}`} aria-labelledby="my-flips-title">
    <div className="flex items-baseline justify-between gap-3">
      <h2 id="my-flips-title" className="font-semibold">{owner.allowed ? "Flips" : "My flips"}</h2>
      {owed > 0 && <p className="text-sm font-semibold text-emerald-600 dark:text-emerald-400">${owed} owed</p>}
    </div>
    <p className="text-sm text-muted-foreground">A flip pays $100 once the carrier shows the policy issued and paid. The licensed agent keeps the full commission.</p>
    <ul className="mt-2 divide-y">{rows.map(r => <li key={r.deal_id} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <div className="min-w-0">
        <p className="font-medium">{r.client ?? "Client"} <span className="text-sm font-normal text-muted-foreground">· {r.carrier ?? "Carrier"} · posted {postedLabel(r.posted_on)}</span></p>
        <p className="text-sm text-muted-foreground">
          {r.role === "writer" ? `Referred by ${r.referrer_name}` : r.role === "referrer" ? `Written by ${r.writer_name}` : `${r.referrer_name} → ${r.writer_name}`} · {flipStatusLabel(r.policy_status)}
        </p>
      </div>
      <div className="flex items-center gap-2">
        <span className={r.bonus_state === "owed" || r.bonus_state === "paid" ? "font-semibold text-emerald-600 dark:text-emerald-400" : "text-sm"}>
          {r.role === "writer" ? "You keep the full commission" : flipBonusLabel(r)}
        </span>
        {owner.allowed && r.bonus_state === "owed" && <Button variant="outline" className="min-h-11" disabled={markPaid.isPending}
          onClick={() => markPaid.mutate(r.deal_id)} aria-label={`Mark the $${Math.round(Number(r.bonus_usd))} flip bonus for ${r.referrer_name} paid`}>Mark paid</Button>}
      </div>
    </li>)}</ul>
    {markPaid.isError && <p role="alert">The payout could not be saved. Try again.</p>}
  </section>;
}
