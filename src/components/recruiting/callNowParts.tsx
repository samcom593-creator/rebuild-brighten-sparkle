import type { ReactNode } from "react";
import { Flame, Trophy } from "lucide-react";

import { CountUp } from "@/components/ui/delight/CountUp";
import { cn } from "@/lib/utils";
import type { StreakState } from "@/lib/recruitCallNow";

/**
 * The pieces both Call now lanes share (2026-12-09): the four-tile scoreboard, the goal
 * bar and the up-next list. Small text here is a span, not a p: the workspace clamps small
 * muted paragraphs to two lines and would override the phone-only hiding.
 */

function Ring({ value, target }: { value: number; target: number }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const pct = Math.min(1, target > 0 ? value / target : 0);
  return (
    <svg viewBox="0 0 64 64" className="h-16 w-16 shrink-0 -rotate-90" aria-hidden="true">
      <circle cx="32" cy="32" r={r} fill="none" strokeWidth="6" className="stroke-border" />
      <circle
        cx="32" cy="32" r={r} fill="none" strokeWidth="6" strokeLinecap="round"
        className="call-now-ring stroke-success"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - pct)}
      />
    </svg>
  );
}

export interface ScoreTilesProps {
  /** The number to take to zero. */
  toDo: { label: string; value: number | null; hint: string };
  /** The licensed slice of it: called first. */
  licensed: { label: string; value: number | null; hint: string };
  today: { value: number | null; target: number; hint: string };
  streak: StreakState;
  /** One line under the tiles on a phone, where the hints are hidden. */
  summary: string;
}

export function ScoreTiles({ toDo, licensed, today, streak, summary }: ScoreTilesProps) {
  const label = "truncate text-[11px] font-semibold uppercase tracking-wide text-muted-foreground sm:text-xs";
  const number = "mt-0.5 text-2xl font-extrabold tabular-nums sm:text-3xl";
  const hint = "hidden text-xs text-muted-foreground sm:block";
  return (
    <>
      <section aria-label="Scoreboard" className="grid grid-cols-4 gap-2 sm:gap-3">
        <div className="call-now-tile min-w-0 rounded-xl border border-primary/40 bg-card p-2 sm:p-3">
          <span className={cn("block", label)}>{toDo.label}</span>
          <span className={cn("block text-foreground", number)}><CountUp value={toDo.value} /></span>
          <span className={hint}>{toDo.hint}</span>
        </div>
        <div className="call-now-tile min-w-0 rounded-xl border border-success/40 bg-card p-2 sm:p-3">
          <span className={cn("block", label)}>{licensed.label}</span>
          <span className={cn("block text-success", number)}><CountUp value={licensed.value} /></span>
          <span className={hint}>{licensed.hint}</span>
        </div>
        <div className="call-now-tile flex min-w-0 items-center gap-3 rounded-xl border border-success/40 bg-card p-2 sm:p-3">
          <div className="hidden sm:block">
            <Ring value={today.value ?? 0} target={today.target} />
          </div>
          <div className="min-w-0">
            <span className={cn("block", label)}>Today</span>
            <span className={cn("block text-success", number)}>
              <CountUp value={today.value} />
              <span className="text-sm font-semibold text-muted-foreground">/{today.target}</span>
            </span>
            <span className={hint}>{today.hint}</span>
          </div>
        </div>
        <div className="call-now-tile min-w-0 rounded-xl border border-primary/40 bg-card p-2 sm:p-3">
          <span className={cn("block", label)}>In a row</span>
          <span className={cn("flex items-center gap-1 text-foreground", number)}>
            <Flame
              key={streak.streak}
              className={cn("h-5 w-5 shrink-0 sm:h-7 sm:w-7", streak.streak > 0 ? "call-now-flame text-primary" : "text-muted-foreground")}
              aria-hidden="true"
            />
            <CountUp value={streak.streak} />
          </span>
          <span className={hint}>Best today {streak.best}. A skip resets it.</span>
        </div>
      </section>
      <span className="block text-xs text-muted-foreground sm:hidden">{summary}</span>
    </>
  );
}

export function GoalBar({ label, value, target, detail }: { label: string; value: number; target: number; detail: string }) {
  return (
    <section aria-label="Goal" className="rounded-xl border border-success/40 bg-card p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <span className="flex items-center gap-1.5 text-sm font-semibold">
          <Trophy className="h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          {label}
        </span>
        <span className="text-sm tabular-nums">
          <span className="text-lg font-extrabold text-success">{value}</span>
          <span className="text-muted-foreground"> of {target}{detail ? ` · ${detail}` : ""}</span>
        </span>
      </div>
      <div
        className="mt-2 h-2.5 overflow-hidden rounded-full bg-muted"
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={target}
        aria-valuenow={Math.min(target, value)}
        aria-label={label}
      >
        <div className="call-now-goal h-full rounded-full bg-success" style={{ width: `${Math.min(100, target > 0 ? (value / target) * 100 : 0)}%` }} />
      </div>
    </section>
  );
}

export function UpNext({ items }: { items: { id: string; name: string; why: string }[] }) {
  if (items.length === 0) return null;
  return (
    <section aria-label="Up next" className="rounded-xl border border-border bg-card p-3">
      <span className="block text-xs font-semibold uppercase tracking-wide text-muted-foreground">Up next</span>
      <ul className="mt-1 divide-y divide-border">
        {items.map((item) => (
          <li key={item.id} className="flex items-center justify-between gap-3 py-2 text-sm">
            <span className="min-w-0 truncate font-medium">{item.name}</span>
            <span className="shrink-0 text-xs text-muted-foreground">{item.why}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** One of the big outcome buttons under "How did it go?". */
export function TapButton({
  icon, label, detail, tone, pressed, disabled, onPress,
}: {
  icon: ReactNode;
  label: string;
  detail: string;
  tone: "win" | "plain";
  pressed: boolean;
  disabled: boolean;
  onPress: (control: Element) => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={pressed}
      onClick={(event) => onPress(event.currentTarget)}
      className={cn(
        "call-now-tap flex min-h-[4rem] items-center gap-3 rounded-xl border px-3 py-2 text-left disabled:opacity-50",
        tone === "win" ? "border-success/60 bg-success/15 text-foreground" : "border-border bg-background text-foreground",
        pressed && "ring-2 ring-primary",
      )}
    >
      {icon}
      <span className="min-w-0">
        <span className="block text-base font-bold leading-tight">{label}</span>
        <span className="block text-xs text-muted-foreground">{detail}</span>
      </span>
    </button>
  );
}
