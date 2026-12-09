/**
 * Gold trend chart (Sam, 2026-12-08): "I like graphs way more... reintroduce the whole graph", in the Finances
 * money board's look. Green bars for the amount (red brand, green money: Sam 12-08), a glowing white (or red, when falling) line for the running
 * average, a live readout that follows the pointer or keyboard, and a pulsing dot on the latest point.
 *
 * Plain SVG and the money board's own classes (src/components/finances/money-board.css): no chart library, so
 * Home pays nothing extra to draw it. Render it inside an element carrying `money-board`, `money-panel` or
 * `money-mini`, which hold the palette.
 */
import { useState, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import "@/components/finances/money-board.css";

export type GoldTrendPoint = {
  key: string;
  /** Full label for the readout, e.g. "Mon, Dec 8". */
  label: string;
  /** Axis label, e.g. "12/8". */
  short: string;
  bar: number;
  /** Running average or target; null leaves a gap. */
  line: number | null;
  /** Extra readout text, e.g. "2 deals". */
  note?: string;
};

export function GoldTrendChart({ points, format, barLabel, lineLabel, up = true, height, ariaLabel }: {
  points: GoldTrendPoint[];
  format: (n: number) => string;
  barLabel: string;
  lineLabel?: string;
  up?: boolean;
  height?: string;
  ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = Math.max(points.length, 1);
  const H = 100;
  const PAD = 6;
  const top = Math.max(1, ...points.map((p) => Math.max(p.bar, p.line ?? 0))) * 1.08;
  const y = (v: number) => PAD + ((top - v) / top) * (H - PAD * 2);
  const linePts = points.map((pt, i) => (pt.line === null ? null : ([i * 10 + 5, y(pt.line)] as const)));
  const drawn = linePts.filter((p): p is readonly [number, number] => p !== null);
  const line = drawn.map(([px, py], i) => `${i ? "L" : "M"}${px} ${py.toFixed(2)}`).join(" ");
  const area = drawn.length > 1
    ? `${line} L${drawn[drawn.length - 1][0]} ${y(0).toFixed(2)} L${drawn[0][0]} ${y(0).toFixed(2)} Z`
    : "";
  const last = drawn[drawn.length - 1];
  const shown = hover ?? points.length - 1;
  const p = points[shown];
  const labelStep = n > 16 ? Math.ceil(n / 8) : n > 12 ? 2 : 1;
  const columns = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };

  if (!p) return null;
  return (
    <div className={cn("money-chart", up ? "money-chart--up" : "money-chart--down")} role="figure" aria-label={ariaLabel}>
      <p className="money-chart__readout" aria-live="polite">
        <span><strong>{p.label}</strong> · <strong>{format(p.bar)}</strong>{p.note ? ` · ${p.note}` : ""}</span>
        <span className="money-chart__key money-chart__key--direct"><span>{barLabel}</span></span>
        {lineLabel && p.line !== null && (
          <span className={cn("money-chart__key", up ? "money-chart__key--line" : "money-chart__key--cb")}>
            <span>{lineLabel} {format(p.line)}</span>
          </span>
        )}
      </p>
      <div className="money-chart__frame" style={height ? { height } : undefined}>
        <svg className="money-chart__svg" viewBox={`0 0 ${n * 10} ${H}`} preserveAspectRatio="none" aria-hidden>
          {[0.25, 0.5, 0.75].map((f) => <line key={f} className="money-chart__grid" x1="0" x2={n * 10} y1={y(top * f)} y2={y(top * f)} />)}
          {points.map((pt, i) => pt.bar > 0 && (
            <rect key={pt.key} style={{ "--i": i } as CSSProperties} x={i * 10 + 1.6} width="6.8" y={y(pt.bar)} height={Math.max(y(0) - y(pt.bar), 0)} rx=".6"
              className={cn("money-chart__bar money-chart__bar--direct", hover !== null && hover !== i && "money-chart__bar--dim")} />
          ))}
          <line className="money-chart__zero" x1="0" x2={n * 10} y1={y(0)} y2={y(0)} />
          {area && <path className="money-chart__area" d={area} />}
          {line && <path className="money-chart__line" d={line} />}
        </svg>
        {last && <span className="money-chart__now" style={{ left: `${(last[0] / (n * 10)) * 100}%`, top: `${last[1]}%` }} aria-hidden />}
        <div className="money-chart__hits" style={columns}>
          {points.map((pt, i) => (
            <button key={pt.key} type="button" className="money-chart__hit" aria-pressed={hover === i}
              aria-label={`${pt.label}: ${format(pt.bar)}${pt.note ? `, ${pt.note}` : ""}`}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(i)} onBlur={() => setHover(null)}
              onClick={() => setHover(i)} />
          ))}
        </div>
      </div>
      <div className="money-chart__axis" style={columns} aria-hidden>
        {points.map((pt, i) => (
          <span key={pt.key} data-on={i === shown} data-hide={(n - 1 - i) % labelStep !== 0}>{pt.short}</span>
        ))}
      </div>
    </div>
  );
}
