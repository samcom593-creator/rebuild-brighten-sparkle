import { useState, type FormEvent } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { Award, Flag, Target, UserPlus } from "lucide-react";
import { AddAgentModal } from "@/components/dashboard/AddAgentModal";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { useAuth } from "@/hooks/useAuth";
import { agentMomentumKey, saveMomentumTargets, useAgentMomentum, type DashboardFocus } from "@/hooks/useAgentMomentum";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format(value);

export function MyDailyStandard() {
  const feed = useAgentMomentum();
  const { user } = useAuth();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<{ deals: string; reviews: string; focus: DashboardFocus } | null>(null);

  const save = useMutation({
    mutationFn: () => saveMomentumTargets(Number(draft?.deals), Number(draft?.reviews), draft!.focus),
    onSuccess: data => {
      cache.setQueryData(agentMomentumKey(user?.id), data);
      setDraft(null);
      toast.success("Personal goals saved");
    },
    onError: () => toast.error("Goals did not save. Try again."),
  });

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (draft && !save.isPending) save.mutate();
  }

  const d = feed.data;
  if (feed.isError && !d) return (
    <p role="alert" className="rounded-lg border border-border p-3 text-sm">Goals could not load.{" "}
      <button type="button" onClick={() => void feed.refetch()} className="font-semibold underline">Retry</button>
    </p>
  );
  if (!d?.has_agent) return null;

  const dealsHit = d.deals_today >= d.personal_deal_goal;
  const hiresKnown = d.licensed_hires_today != null && d.licensed_hire_goal != null;
  const hiresHit = hiresKnown && d.licensed_hires_today! >= d.licensed_hire_goal!;
  const reviewsHit = d.reviews_today >= d.review_goal;
  const premiumHit = d.ap_today >= d.ap_target;
  const best = d.best_day_deals > 0 && d.deals_today === d.best_day_deals;
  return (
    <section aria-labelledby="my-momentum" data-testid="my-daily-standard" className="space-y-4 rounded-xl border border-border border-t-2 border-t-primary bg-card p-4 sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="my-momentum" className="flex items-center gap-2 text-xl font-bold"><Flag className="h-4 w-4 text-primary" aria-hidden /> Today’s goals</h2>
          <p className="mt-1 text-sm text-muted-foreground">Agency standard · {d.goal} posted {d.goal === 1 ? "deal" : "deals"} per day</p>
          {d.agency_ap_goal != null && <p className="mt-1 text-sm font-semibold text-foreground">{money(d.agency_ap_goal)} agency premium goal per day</p>}
        </div>
        {!draft && <Button type="button" variant="outline" size="sm" className="min-h-11"
          onClick={() => setDraft({ deals: String(d.personal_deal_goal), reviews: String(d.review_goal), focus: d.focus })}>
          Edit my goals
        </Button>}
      </div>
      {draft && (
        <form onSubmit={submit} className="grid gap-3 rounded-lg border border-border bg-background p-3 sm:grid-cols-3">
          <div className="space-y-1"><Label htmlFor="momentum-deals">Deals per day</Label>
            <Input id="momentum-deals" type="number" min={d.goal} max="50" required value={draft.deals} onChange={event => setDraft({ ...draft, deals: event.target.value })} />
          </div>
          <div className="space-y-1"><Label htmlFor="momentum-reviews">Call reviews per day</Label>
            <Input id="momentum-reviews" type="number" min="1" max="20" required value={draft.reviews} onChange={event => setDraft({ ...draft, reviews: event.target.value })} />
          </div>
          <div className="space-y-1"><Label htmlFor="momentum-focus">Home shortcut</Label>
            <select id="momentum-focus" value={draft.focus} onChange={event => setDraft({ ...draft, focus: event.target.value as DashboardFocus })}
              className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm">
              <option value="production">My leads</option><option value="training">Training</option><option value="income">Commissions</option>
            </select>
          </div>
          <div className="flex flex-wrap gap-2 sm:col-span-3">
            <Button type="submit" className="min-h-11" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save goals"}</Button>
            <Button type="button" variant="ghost" className="min-h-11" disabled={save.isPending} onClick={() => setDraft(null)}>Cancel</Button>
          </div>
        </form>
      )}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="space-y-2">
          <p className="flex justify-between gap-2 text-sm font-semibold">Posted premium <span className={cn("tabular-nums", premiumHit && "text-success")}>{money(d.ap_today)} / {money(d.ap_target)}</span></p>
          <Progress value={Math.min(100, 100 * d.ap_today / d.ap_target)} aria-label="Daily posted premium target" className={cn("h-2", premiumHit && "[&>div]:bg-success")} />
        </div>
        <div className="space-y-2">
          <p className="flex justify-between gap-2 text-sm font-semibold">Personal deal goal <span className={cn("tabular-nums", dealsHit && "text-success")}>{d.deals_today} / {d.personal_deal_goal}</span></p>
          <Progress value={Math.min(100, 100 * d.deals_today / d.personal_deal_goal)} aria-label="Personal deal goal progress" className={cn("h-2", dealsHit && "[&>div]:bg-success")} />
        </div>
        {hiresKnown && <div className="space-y-2">
          <p className="flex justify-between gap-2 text-sm font-semibold">Licensed hires <span className={cn("tabular-nums", hiresHit && "text-success")}>{d.licensed_hires_today} / {d.licensed_hire_goal}</span></p>
          <Progress value={Math.min(100, 100 * d.licensed_hires_today! / d.licensed_hire_goal!)} aria-label="Licensed hire goal progress" className={cn("h-2", hiresHit && "[&>div]:bg-success")} />
          <AddAgentModal inviteOnly trigger={<Button variant="link" size="sm" className="min-h-9 px-0 text-xs"><UserPlus className="size-4" aria-hidden /> Get my hiring link</Button>} />
        </div>}
        <div className="space-y-2">
          <p className="flex justify-between gap-2 text-sm font-semibold">Call reviews <span className={cn("tabular-nums", reviewsHit && "text-success")}>{d.reviews_today} / {d.review_goal}</span></p>
          <Progress value={Math.min(100, 100 * d.reviews_today / d.review_goal)} aria-label="Call review goal progress" className={cn("h-2", reviewsHit && "[&>div]:bg-success")} />
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-border pt-3 text-sm">
        <span className="inline-flex items-center gap-1.5 text-muted-foreground"><Award className="h-4 w-4 text-primary" aria-hidden />{d.review_points_week} review points this week</span>
        {d.best_day_deals > 0 && <span className={cn("inline-flex items-center gap-1.5 text-muted-foreground", best && "font-semibold text-success")}>
          <Target className="h-4 w-4" aria-hidden />{best ? d.deals_today > d.previous_best_day_deals ? "New personal best" : "Personal best matched" : "Best day"} · {d.best_day_deals} {d.best_day_deals === 1 ? "deal" : "deals"} in 90 days
        </span>}
        {d.streak > 0 && <span className="text-muted-foreground">{d.streak}-day agency standard streak</span>}
        <Link to="/dashboard/training/library?tab=audit" className="inline-flex min-h-11 items-center font-semibold text-primary hover:underline">Review my calls</Link>
      </div>
    </section>
  );
}
