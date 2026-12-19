import { Link } from "react-router-dom";
import { motion } from "framer-motion";
import { Card } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { CheckCircle2, ArrowRight, Clock, Compass } from "lucide-react";
import { useNextStep, NextStepRow } from "@/hooks/useNextStep";
import { cn } from "@/lib/utils";

interface Props {
  application_id?: string | null;
  agent_id?: string | null;
  compact?: boolean;
}

export function NextStepCard({ application_id, agent_id, compact = false }: Props) {
  const { data: row, isLoading } = useNextStep({ application_id, agent_id });

  if (isLoading) {
    return (
      <Card className="p-5 border border-border/40 bg-card animate-pulse">
        <div className="h-6 w-48 bg-muted/30 rounded mb-3" />
        <div className="h-3 w-full bg-muted/20 rounded" />
      </Card>
    );
  }

  if (!row) return null;
  // A closed / lost application row is not a next step for a signed-in agent
  // (KJ's home rendered "STAGE 99 / 18 · CLOSED (LOST / DROPPED)" for his own
  // stale application while he runs Vantage at 105%). Hide it.
  if (/closed|lost|dropped/i.test(String(row.stage_key ?? ""))) return null;

  // Sam 2026-12-18: this card is the agent's or applicant's own path. It shows the next
  // action and progress only; overdue clocks, days-in-stage and stall styling stay in the
  // Next Step Engine admin views.
  const accent = "text-info";
  const pct = Math.max(0, Math.min(100, Math.round(Number(row.percent_complete) || 0)));
  const done = row.completed_stages?.length ?? 0;
  const ahead = Math.max(0, (row.upcoming_stages?.length ?? 1) - 1);

  return (
    <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.35 }}>
      <Card className="p-5 sm:p-6 transition-colors border-info/30 bg-white dark:bg-card">
        <div className="flex items-start justify-between gap-4 mb-4">
          <div className="flex items-start gap-3 min-w-0">
            <div className="rounded-md p-3 border shrink-0 bg-info/15 border-info/30">
              <Compass className={cn("h-6 w-6", accent)} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                {/* Off the ladder (closed) there is no "stage 99 of 19" to show; the stage name beside it says where they are. */}
                {row.order_index <= row.total_stages && (
                  <Badge variant="secondary" className="text-[11px] uppercase tracking-wider">
                    Stage {row.order_index} / {row.total_stages}
                  </Badge>
                )}
                <span className="text-[12px] text-muted-foreground uppercase tracking-wider">{row.stage_display_name}</span>
              </div>
              <h2 className="text-xl sm:text-2xl font-bold tracking-tight mt-1">Next: {row.next_action_label}</h2>
            </div>
          </div>
          {pct > 0 && <div className="text-right shrink-0">
            <div className={cn("text-3xl font-bold tabular-nums leading-none", accent)}>{pct}%</div>
            <div className="text-[11px] text-muted-foreground uppercase tracking-wider mt-1">progress</div>
          </div>}
        </div>

        {pct > 0 && <Progress value={pct} className="h-2 mb-4" />}

        {row.next_action_url && (
          <Link
            to={row.next_action_url.startsWith("http") ? row.next_action_url : row.next_action_url}
            className="inline-flex items-center justify-center w-full gap-2 rounded-md px-4 py-2.5 text-sm font-semibold transition-colors bg-info/20 border border-info/30 text-foreground hover:bg-info/30"
          >
            {row.next_action_label} <ArrowRight className="h-4 w-4" />
          </Link>
        )}

        {!compact && (row.completed_stages || row.upcoming_stages) && (
          <details className="mt-4 pt-4 border-t border-border/40 group">
            <summary className="cursor-pointer text-[12px] text-muted-foreground uppercase tracking-[0.18em] hover:text-foreground transition-colors">
              See the full path{done > 0 ? ` · ${done} done` : ""}{ahead > 0 ? ` · ${ahead} ahead` : ""}
            </summary>
            <ol className="mt-3 space-y-1.5 text-sm">
              {row.completed_stages?.map((s) => (
                <li key={s.key} className="flex items-center gap-2 text-emerald-300/80">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>{s.order}. {s.name}</span>
                </li>
              ))}
              <li className={cn("flex items-center gap-2 font-semibold", accent)}>
                <ArrowRight className="h-3.5 w-3.5" />
                <span>{row.order_index}. {row.stage_display_name} (you are here)</span>
              </li>
              {row.upcoming_stages?.slice(1).map((s) => (
                <li key={s.key} className="flex items-center gap-2 text-muted-foreground">
                  <Clock className="h-3.5 w-3.5" />
                  <span>{s.order}. {s.name}</span>
                </li>
              ))}
            </ol>
          </details>
        )}
      </Card>
    </motion.div>
  );
}

export default NextStepCard;
