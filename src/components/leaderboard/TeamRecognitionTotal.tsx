import { useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { useProductionRealtime } from "@/hooks/useProductionRealtime";
import { useSamPrivateAccess } from "@/hooks/useSamPrivateAccess";
import { supabase } from "@/integrations/supabase/client";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
type Period = { start: string; end: string };
type Props = Period & { privateView?: boolean; onToggle?: () => void; onBreakdown?: () => void };

export function TeamRecognitionTotal({ start, end, privateView = false, onToggle, onBreakdown }: Props) {
  const { user } = useAuth();
  const query = useQuery({
    queryKey: ["team-recognition-total", user?.id, start, end, privateView],
    enabled: Boolean(user?.id),
    staleTime: 60_000,
    gcTime: privateView ? 0 : 300_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("galaxy_recognition_total", { p_start: start, p_end: end, p_true: privateView });
      if (error) throw error;
      if (!data || typeof data !== "object" || Array.isArray(data) ||
          typeof data.amount !== "number" || !Number.isFinite(data.amount) ||
          typeof data.deals !== "number" || !Number.isSafeInteger(data.deals) || data.deals < 0) {
        throw new Error("Team total unavailable");
      }
      return { amount: data.amount, deals: data.deals };
    },
  });
  useProductionRealtime(() => { if (user) void query.refetch(); });
  const title = privateView ? "True production" : "Team production";
  return (
    <section aria-label={title} className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
      <div>
        <h2 className="text-sm font-semibold text-muted-foreground">{title}</h2>
        {query.data ? <>
          {!privateView && <p className="text-xs text-muted-foreground">Recognition total</p>}
          <strong className="text-2xl font-bold tabular-nums text-foreground">{dollars.format(query.data.amount)}{privateView && " AP"}</strong>
          <p className="mt-1 text-sm text-muted-foreground">Team deals · {query.data.deals}</p>
        </> : query.isError ? <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Retry team total</Button>
          : <span role="status" className="text-sm">Loading total…</span>}
        {privateView && <p className="mt-1 text-xs text-muted-foreground">Each policy counts once, including shared closes.</p>}
      </div>
      {onToggle && <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" aria-pressed={privateView} onClick={onToggle}>{privateView ? "Hide true production" : "Show true production"}</Button>
        {privateView && onBreakdown && <Button type="button" size="sm" variant="outline" onClick={onBreakdown}>Producer breakdown</Button>}
      </div>}
    </section>
  );
}

export function HomeTeamRecognition({ start, end, presenting, onBreakdown, children }: Period & { presenting: boolean; onBreakdown: () => void; children?: ReactNode }) {
  const owner = useSamPrivateAccess();
  const [revealed, setRevealed] = useState(false);
  const mayReveal = owner.allowed && !presenting;
  return <><TeamRecognitionTotal start={start} end={end} privateView={mayReveal && revealed}
    onToggle={mayReveal ? () => setRevealed(value => !value) : undefined} onBreakdown={onBreakdown} />
    {mayReveal && revealed && children}</>;
}
