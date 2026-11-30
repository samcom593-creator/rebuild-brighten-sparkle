import { Rocket, Sparkles } from "lucide-react";
import { addDays, isDayKey } from "@/lib/scoreboardPeriod";
import { cn } from "@/lib/utils";

export function ProductionMilestone({ firstDate, endExclusive, today }: {
  firstDate?: string | null;
  endExclusive: string;
  today: string;
}) {
  if (!isDayKey(firstDate) || !isDayKey(endExclusive)) return null;
  const reference = endExclusive > today ? today : addDays(endExclusive, -1);
  if (firstDate > reference || reference >= addDays(firstDate, 7)) return null;
  const firstDay = firstDate === reference;
  const Icon = firstDay ? Sparkles : Rocket;
  return (
    <span title="Based on the producer’s first recorded sale" className={cn(
      "inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-extrabold leading-4",
      firstDay ? "border-tone-gold/40 bg-tone-gold/15 text-tone-gold" : "border-tone-cool/40 bg-tone-cool/15 text-tone-cool",
    )}>
      <Icon className="size-3" aria-hidden="true" />{firstDay ? "First day" : "First week"}
    </span>
  );
}
