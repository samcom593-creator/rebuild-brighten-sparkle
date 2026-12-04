import { Flag, Trophy } from "lucide-react";
import { CountUp } from "@/components/ui/delight/CountUp";

export function RaceMeter({ title, value, target, detail, format, tone = "red" }: {
  title: string; value: number; target: number; detail: string;
  format?: (n: number) => string; tone?: "red" | "blue" | "teal";
}) {
  const percent = target > 0 ? Math.min(100, Math.max(0, value / target * 100)) : 0;
  const Icon = target > 0 && value >= target ? Trophy : Flag;
  return <section className="galaxy-race" data-tone={tone} aria-label={title}>
    <div className="galaxy-race__label"><Icon aria-hidden="true" size={17} /><h2>{title}</h2></div>
    <div className="galaxy-race__score"><strong><CountUp value={value} format={format} /></strong><span>of {format ? format(target) : target.toLocaleString("en-US")}</span></div>
    {target > 0 && <div className="galaxy-race__track" role="meter" aria-label={title} aria-valuemin={0} aria-valuemax={target} aria-valuenow={Math.min(target,value)}>
      <span style={{ width: percent + "%" }} />
    </div>}
    <p>{detail}</p>
  </section>;
}
