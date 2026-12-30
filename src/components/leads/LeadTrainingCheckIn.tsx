import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/hooks/useAuth";
import { looseSupabase } from "@/lib/looseSupabase";
import { clockLabel, needsLeads, type LeadTrainingBoard, type LeadTrainingStatus } from "@/lib/leadTraining";

/** Agent Home: one tap tells the owner you're in lead training today. */
export function LeadTrainingCheckIn() {
  const { user } = useAuth();
  const cache = useQueryClient();
  const key = ["lead-training-status", user?.id];
  const status = useQuery({
    queryKey: key,
    enabled: Boolean(user?.id),
    staleTime: 30_000,
    refetchInterval: (query) => (query.state.data as LeadTrainingStatus | null | undefined)?.checked_in_at ? 60_000 : false,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<LeadTrainingStatus>("my_lead_training_status");
      if (error) throw error;
      return data;
    },
  });
  const checkIn = useMutation({
    mutationFn: async () => {
      const { error } = await looseSupabase.rpc("lead_training_check_in");
      if (error) throw error;
    },
    onSuccess: () => cache.invalidateQueries({ queryKey: key }),
  });
  const s = status.data;
  if (!s?.eligible) return null;
  const leads = s.unworked_leads ?? 0;
  return <section aria-labelledby="lead-training-title" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-primary/40 bg-card p-4">
    <div className="min-w-0 space-y-1">
      <h2 id="lead-training-title" className="font-semibold">Lead training</h2>
      <p className="text-sm">{s.checked_in_at
        ? leads > 0 ? `Checked in at ${clockLabel(s.checked_in_at)}. ${leads.toLocaleString()} leads are ready in My Leads.` : `Checked in at ${clockLabel(s.checked_in_at)}. Your leads land in My Leads as soon as they're sent.`
        : "In the training room today? Check in so your leads get sent."}</p>
      {checkIn.isError && <p role="alert" className="text-sm">Check-in didn't save. Try again.</p>}
    </div>
    {s.checked_in_at
      ? <Button asChild variant="outline" className="min-h-11"><Link to="/dashboard/my-leads">Open My Leads</Link></Button>
      : <Button className="min-h-11" disabled={checkIn.isPending} onClick={() => checkIn.mutate()}>{checkIn.isPending ? "Checking in…" : "I'm in lead training"}</Button>}
  </section>;
}

/** Owner Home: the quick link, with today's count. */
export function LeadTrainingOwnerLink() {
  const { user } = useAuth();
  const board = useQuery({
    queryKey: ["lead-training-board", user?.id],
    enabled: Boolean(user?.id),
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<LeadTrainingBoard>("lead_training_board");
      if (error) throw error;
      return data;
    },
  });
  const agents = board.data?.agents ?? [];
  const waiting = agents.filter(needsLeads).length;
  return <Link to="/dashboard/lead-training" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
    Lead training{agents.length ? ` · ${agents.length} checked in` : ""}{waiting ? `, ${waiting} need leads` : ""} <ArrowUpRight className="h-4 w-4" aria-hidden />
  </Link>;
}
