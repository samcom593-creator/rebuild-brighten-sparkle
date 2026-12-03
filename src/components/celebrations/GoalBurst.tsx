import { useEffect, useRef, useState, type ReactNode } from "react";
import { playSoundEffect } from "@/lib/soundEngine";
import { areDealCelebrationsSuppressed } from "@/lib/dealCelebrations";

export function GoalBurst({ value, target, children }: { value?: number; target: number; children: ReactNode }) {
  const previous = useRef<{ value: number; target: number } | null>(null);
  const [burst, setBurst] = useState(false);
  useEffect(() => {
    const before = previous.current;
    previous.current = value != null && Number.isFinite(value) ? { value, target } : null;
    if (value == null || !before || before.target !== target || target <= 0 || before.value >= target || value < target ||
      document.hidden || areDealCelebrationsSuppressed() || window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches) return;
    setBurst(true);
    playSoundEffect("chime");
  }, [value, target]);
  useEffect(() => {
    if (!burst) return;
    const timeout = setTimeout(() => setBurst(false), 2900);
    return () => clearTimeout(timeout);
  }, [burst]);
  return <div className="goal-burst">{children}{burst && <span className="goal-burst-receipt" role="status">Goal hit!</span>}</div>;
}
