import { TrendingUp } from "lucide-react";
import { changeText, usdCents } from "@/lib/moneyBoard";
import { cn } from "@/lib/utils";

/** A tie never earns an arrow. Negative baselines and tiny changes stay in dollars. */
export function MoneyComparison({ current, previous, label, hourly, hero }: {
  current: number; previous: number; label: string; hourly?: boolean; hero?: boolean;
}) {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  const diff = Math.round(current * 100) - Math.round(previous * 100);
  const unit = hourly ? "/hr" : "";
  const delta = changeText(current, previous, unit);
  const rise = delta && !/^\+?0(\.0+)?%$/.test(delta) && diff >= 100 ? delta : "+" + usdCents(diff / 100) + unit;
  return <span className={cn("money-chip max-w-full !whitespace-normal", hero && "money-board__delta", diff > 0 ? "money-chip--up" : "money-chip--gold")}>
    {diff > 0 && <TrendingUp className="size-4 shrink-0" aria-hidden />}
    {diff > 0 ? rise + " vs " + label : diff < 0 ? usdCents(-diff / 100) + unit + " below " + label : "Level with " + label}
  </span>;
}
