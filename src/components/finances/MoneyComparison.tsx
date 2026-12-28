import { TrendingUp } from "lucide-react";
import { changeText, usdCents } from "@/lib/moneyBoard";
import { cn } from "@/lib/utils";

/** Positive-only (Sam 2026-12-18): renders only when the period is ahead. A tie or a drop renders nothing.
 *  Negative baselines and tiny changes stay in dollars. */
export function MoneyComparison({ current, previous, label, hourly, hero }: {
  current: number; previous: number; label: string; hourly?: boolean; hero?: boolean;
}) {
  if (!Number.isFinite(current) || !Number.isFinite(previous)) return null;
  const diff = Math.round(current * 100) - Math.round(previous * 100);
  const unit = hourly ? "/hr" : "";
  const delta = changeText(current, previous, unit);
  const rise = delta && !/^\+?0(\.0+)?%$/.test(delta) && diff >= 100 ? delta : "+" + usdCents(diff / 100) + unit;
  if (diff <= 0) return null;
  return <span className={cn("money-chip max-w-full !whitespace-normal money-chip--up", hero && "money-board__delta")}>
    <TrendingUp className="size-4 shrink-0" aria-hidden />
    {rise + " vs " + label}
  </span>;
}
