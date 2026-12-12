import { useAgentIdentity } from "@/hooks/useAgentIdentity";
import { useProducerWorkspace } from "@/hooks/useProducerWorkspace";
import { Flame, Trophy } from "lucide-react";
import { productionStreak } from "@/lib/producerWorkspace";
import { RaceMeter } from "./RaceMeter";

const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 }).format;

export default function PersonalPace() {
  const identity = useAgentIdentity();
  const progress = useProducerWorkspace(identity.agentId);
  if (identity.isError || progress.isError) return <p role="status">Your production pace is temporarily unavailable.</p>;
  if (identity.isLoading || (identity.agentId && progress.isPending)) return <p role="status">Loading your production pace…</p>;
  if (!progress.data) return <p>Personal pace is available to rostered producers. Team standings are on the leaderboard.</p>;
  const { production_ap, target_ap, selling_days_remaining } = progress.data;
  const remaining = Math.max(0, target_ap - production_ap);
  const { days, today, period_start } = progress.data;
  const streak = productionStreak(days, today);
  const best = days.filter(day => day.day >= period_start && day.day <= today && day.production_ap > 0 && day.deals > 0)
    .reduce<(typeof days)[number] | null>((leader, day) => !leader || day.production_ap > leader.production_ap ? day : leader, null);
  return <div className="galaxy-personal-race"><RaceMeter title="My monthly production" value={production_ap} target={target_ap} format={money}
    detail={remaining ? money(remaining) + " to goal · " + selling_days_remaining + " scheduled selling days left" : "Monthly production goal reached"} />
    <dl className="galaxy-personal-records">
      <div><dt><Flame size={16} />Current selling streak</dt><dd>{streak.current} scheduled {streak.current === 1 ? "day" : "days"}</dd></div>
      {best && <div><dt><Trophy size={16} />Best day this month</dt><dd>{money(best.production_ap)} · <time dateTime={best.day}>{new Date(best.day + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" })}</time></dd></div>}
    </dl>
  </div>;
}
