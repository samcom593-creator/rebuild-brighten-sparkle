// One decision waiting on the owner. A tap opens a 5-second Undo window; the
// answer is sent only when that window closes. An answered card folds to a line.
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { CcCard } from "@/lib/command-center/types";

export const UNDO_MS = 5_000;

interface DecisionCardProps {
  card: CcCard;
  /** The saved answer, if there is one. */
  answer?: string;
  /** Only the row's owner answers; everyone else sees the card without buttons. */
  canAnswer: boolean;
  onAnswer: (cardId: string, answer: string) => Promise<void>;
}

type Phase = { step: "idle" | "failed" } | { step: "undo" | "sending"; answer: string };

const FADE = "motion-safe:animate-in motion-safe:fade-in motion-safe:duration-200 motion-safe:ease-out";

export function DecisionCard({ card, answer, canAnswer, onAnswer }: DecisionCardProps) {
  const [phase, setPhase] = useState<Phase>({ step: "idle" });
  const [changing, setChanging] = useState(false);
  // Deliberately not cleared on unmount: leaving the page is not Undo, so the
  // answer the owner tapped still goes out when its window closes.
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const send = async (next: string) => {
    setPhase({ step: "sending", answer: next });
    try {
      await onAnswer(card.id, next);
      setChanging(false);
      setPhase({ step: "idle" });
    } catch {
      setPhase({ step: "failed" });
    }
  };

  const choose = (next: string) => {
    clearTimeout(timer.current);
    setPhase({ step: "undo", answer: next });
    timer.current = setTimeout(() => void send(next), UNDO_MS);
  };

  const undo = () => {
    clearTimeout(timer.current);
    setPhase({ step: "idle" });
  };

  const busy = phase.step === "undo" || phase.step === "sending";

  if (answer && !changing && !busy && phase.step !== "failed") {
    return (
      <div className={`flex min-h-11 items-center justify-between gap-2 rounded-lg border bg-card px-3 py-1 ${FADE}`}>
        <div className="min-w-0 text-sm">
          <div className="truncate text-muted-foreground">{card.title}</div>
          <div className="break-words font-medium">Answered: {answer}</div>
        </div>
        {canAnswer && (
          <Button type="button" variant="ghost" className="h-11 shrink-0" aria-label={`Change answer: ${card.title}`} onClick={() => setChanging(true)}>
            Change
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="rounded-lg border bg-card p-3">
      <h3 className="text-sm font-semibold">{card.title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{card.why}</p>
      {!canAnswer ? (
        <p className="mt-3 text-sm font-medium">Waiting on the owner</p>
      ) : busy ? (
        <div role="status" className={`mt-3 flex min-h-11 items-center justify-between gap-2 rounded-md bg-muted px-3 py-2 ${FADE}`}>
          <span className="min-w-0 break-words text-sm">
            {phase.step === "undo" ? "Your answer" : "Sending"}: {phase.answer}
          </span>
          {phase.step === "undo" && (
            <Button type="button" variant="outline" className="h-11 shrink-0" onClick={undo}>
              Undo
            </Button>
          )}
        </div>
      ) : (
        <div className="mt-3 flex flex-col gap-2">
          {phase.step === "failed" && (
            <p role="alert" className="text-sm text-destructive">Could not send your answer. Tap it again.</p>
          )}
          {card.options.map((option) => (
            <Button
              key={option.label}
              type="button"
              variant="outline"
              className="h-auto min-h-11 w-full justify-between whitespace-normal py-2 text-left"
              onClick={() => choose(option.label)}
            >
              <span>{option.label}</span>
              {option.cost && <span className="shrink-0 tabular-nums">{option.cost}</span>}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
