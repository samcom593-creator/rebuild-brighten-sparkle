import { useEffect, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { useAnimatedCounter } from "@/hooks/useAnimatedCounter";

function Running({ value, duration, format }: { value: number; duration: number; format: (n: number) => string }) {
  const { count } = useAnimatedCounter(value, { duration, startOnView: false });
  return <>{format(count)}</>;
}

/**
 * A figure that counts up once, on mount, using the existing counter hook.
 * After the run (and under reduced motion) it prints the real value directly, so a later
 * refetch changes the number at once and never replays the entrance.
 * `delayMs` staggers a row of figures; before its turn the figure shows the count's start.
 */
export function CountOnMount({
  value,
  format = (n) => n.toLocaleString("en-US"),
  duration = 900,
  delayMs = 0,
  className,
}: {
  value: number;
  format?: (n: number) => string;
  duration?: number;
  delayMs?: number;
  className?: string;
}) {
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<"wait" | "run" | "done">(delayMs > 0 ? "wait" : "run");

  useEffect(() => {
    if (reduced) return;
    let finish: ReturnType<typeof setTimeout> | undefined;
    const start = setTimeout(() => {
      setPhase("run");
      finish = setTimeout(() => setPhase("done"), duration + 80);
    }, delayMs);
    return () => {
      clearTimeout(start);
      if (finish) clearTimeout(finish);
    };
  }, [reduced, delayMs, duration]);

  let body: React.ReactNode;
  if (reduced || !Number.isFinite(value) || phase === "done") body = format(value);
  else if (phase === "wait") body = format(0);
  else body = <Running value={value} duration={duration} format={format} />;
  return <span className={className}>{body}</span>;
}
