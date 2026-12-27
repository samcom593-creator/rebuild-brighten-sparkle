import { useEffect, useMemo, useRef, useState } from "react";
import { Trophy } from "lucide-react";
import { CountUp } from "@/components/ui/delight/CountUp";
import { celebrate, prefersReducedMotion } from "@/lib/celebrate";
import {
  CLEAR_WATCH_START, leadResultLabel, leadResultProgress, leadResultTail, observeListClear,
  type LeadResultProgress, type LeadResultRow,
} from "@/lib/leadResultProgress";
import { cn } from "@/lib/utils";
import "./lead-result-strip.css";

/** The burst rises from the strip when it is on screen, otherwise from the middle of the screen. */
function burstOrigin(element: Element | null): Element | undefined {
  if (!element || typeof window === "undefined") return undefined;
  const rect = element.getBoundingClientRect();
  return rect.bottom > 0 && rect.top < window.innerHeight ? element : undefined;
}

/**
 * One line over the lead list (2026-12-25): how many of the agent's own leads have a saved result, and a small win
 * when the last one gets one during this visit. Counted from the rows the page already loaded
 * (src/lib/leadResultProgress.ts says what counts and why). Fixed height in every state, so nothing below it moves.
 *
 * The win: the count bumps on every result (CountUp), and when the list clears the trophy pops, "List cleared" is
 * said, and celebrate("booked") draws one medium burst with a chime. Under reduced motion the same words appear
 * without the pop and celebrate draws nothing; the chime follows the sound toggle, which is its own choice.
 */
export function LeadResultStrip({ rows, resultSaves, className }: {
  rows: ReadonlyArray<LeadResultRow>;
  /** Results saved on this page during this visit. Only a save can turn the list into a win. */
  resultSaves: number;
  className?: string;
}) {
  const progress = useMemo(() => leadResultProgress(rows), [rows]);
  const strip = useRef<HTMLElement>(null);
  const watch = useRef(CLEAR_WATCH_START);
  const seen = useRef<LeadResultProgress | null>(null);
  const [cleared, setCleared] = useState<"motion" | "static" | null>(null);

  useEffect(() => {
    // A save alone is not a new look at the list; the rows it changes are.
    if (seen.current === progress) return;
    seen.current = progress;
    const step = observeListClear(watch.current, progress, resultSaves);
    watch.current = step.next;
    if (step.fire) {
      setCleared(prefersReducedMotion() ? "static" : "motion");
      void celebrate("booked", burstOrigin(strip.current));
    } else if (!progress.complete) {
      setCleared(null);
    }
  }, [progress, resultSaves]);

  if (progress.total === 0) return null;
  const label = leadResultLabel(progress);
  const held = progress.held > 0 ? ` · ${progress.held} held` : "";
  const showCleared = progress.complete && cleared !== null;
  return (
    <section
      ref={strip}
      className={cn("lead-result-strip", className)}
      data-state={progress.complete ? "complete" : "open"}
      data-motion={showCleared ? cleared : undefined}
      aria-label="Your lead results"
      data-testid="lead-result-strip"
    >
      <p className="lead-result-strip__label" title={showCleared ? `List cleared. ${label}` : label}>
        {progress.complete ? (
          <>
            <Trophy className={cn("lead-result-strip__trophy", cleared === "motion" && "apex-pop")} aria-hidden="true" />
            {showCleared ? (
              <span><strong>List cleared</strong>{" · "}{label.charAt(0).toLowerCase() + label.slice(1)}</span>
            ) : <span>{label}</span>}
          </>
        ) : (
          <span><CountUp value={progress.withResult} />{leadResultTail(progress)}{held}</span>
        )}
      </p>
      <div
        className="lead-result-strip__track"
        role="progressbar"
        aria-label="Leads with a result"
        aria-valuemin={0}
        aria-valuemax={progress.total}
        aria-valuenow={progress.withResult}
        aria-valuetext={label}
      >
        <span style={{ transform: `scaleX(${progress.withResult / progress.total})` }} />
      </div>
      {/* Present from the first paint, so a screen reader hears the clear when the words arrive. */}
      <span className="sr-only" role="status">{showCleared ? `List cleared. ${label}.` : ""}</span>
    </section>
  );
}
