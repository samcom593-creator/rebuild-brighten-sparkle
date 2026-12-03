import { GoalBurst } from "@/components/celebrations/GoalBurst";
import { Check } from "lucide-react";
import { Progress } from "@/components/ui/progress";

/** Each small target gets one lens per unit. The visible count beside it can exceed the goal. */
export function GoalBubbles({ actual, goal, label }: { actual?: number; goal: number; label: string }) {
  if (actual == null || !Number.isFinite(actual) || !Number.isSafeInteger(goal) || goal < 1) return null;
  if (goal > 20) return <GoalBurst value={actual} target={goal}><Progress className="h-2" value={actual} max={goal} aria-label={label} /></GoalBurst>;
  return (
    <GoalBurst value={actual} target={goal}><div className="galaxy-goal-bubbles" role="meter" aria-label={label}
      aria-valuemin={0} aria-valuemax={goal} aria-valuenow={Math.min(goal, Math.max(0, actual))}
      aria-valuetext={`${actual} of ${goal}`}>
      {Array.from({ length: goal }, (_, index) => ( // stable-key-allow:fixed-unit-of-target
        <span key={index} className="galaxy-goal-bubble" data-earned={index < actual} aria-hidden="true">
          {index < actual && <Check strokeWidth={3} />}
        </span>
      ))}
    </div></GoalBurst>
  );
}
