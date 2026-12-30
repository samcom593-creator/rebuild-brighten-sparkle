import { useReducedMotion } from "framer-motion";
import "./home-game.css";

/**
 * Progress bar for the premium target card. The fill grows from zero to its real value on
 * mount (scaleX from the left); the tick marks come from the existing meter class. At 100
 * percent or more one sheen sweeps across. Motion classes are left off under reduced motion.
 */
export function TargetMeter({ percent, label }: { percent: number; label: string }) {
  const reduced = useReducedMotion();
  const safe = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(safe)}
      className="galaxy-production-target__meter relative mt-4 h-3 w-full overflow-hidden rounded-full bg-secondary"
    >
      <div
        data-testid="target-meter-fill"
        className={reduced ? "galaxy-meter-fill" : "galaxy-meter-fill galaxy-meter-fill--enter"}
        style={{ transform: `scaleX(${safe / 100})` }}
      />
      {safe >= 100 && !reduced && <span data-testid="target-meter-sheen" className="galaxy-meter-sheen" aria-hidden />}
    </div>
  );
}
