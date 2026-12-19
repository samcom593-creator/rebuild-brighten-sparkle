import { Flame, Trophy } from "lucide-react";
import { nextCallGoal, type RunTotals } from "@/lib/galaxyDialerRun";

type Props = { totals: RunTotals; flash?: string | null; slim?: boolean };

/**
 * The agent's own run today (Sam 12-19: make dialing gamified). Their own work only, every number climbing; never lead
 * counts, lead age, lead grades or anyone else's numbers.
 */
export function GalaxyRunScore({ totals, flash = null, slim = false }: Props) {
  const goal = nextCallGoal(totals.calls);
  const span = Math.max(1, goal.goal - goal.from);
  const pct = Math.min(100, Math.max(4, ((totals.calls - goal.from) / span) * 100));
  return (
    <section className={slim ? "grs grs--slim" : "grs"} aria-label="Your run today">
      <dl className="grs__stats">
        <div><dt>Calls</dt><dd>{totals.calls}</dd></div>
        <div><dt>Talks</dt><dd>{totals.talks}</dd></div>
        <div><dt>Call-backs</dt><dd>{totals.callbacks}</dd></div>
        <div className={totals.sold > 0 ? "is-money" : undefined}><dt>Sold</dt><dd>{totals.sold}</dd></div>
        {totals.streak >= 3 ? (
          <div className="grs__streak"><dt><Flame className="size-3.5" aria-hidden />In a row</dt><dd>{totals.streak}</dd></div>
        ) : null}
      </dl>
      {!slim ? (
        <div className="grs__goal">
          <span className="grs__bar" aria-hidden><i style={{ width: `${pct}%` }} /></span>
          <small>
            {totals.calls === 0 ? "Your first call starts the run." : `${goal.left} more ${goal.left === 1 ? "call" : "calls"} to ${goal.goal}`}
            {totals.best >= 5 && totals.best > totals.streak ? <> · <Trophy className="inline size-3" aria-hidden /> best streak {totals.best}</> : null}
          </small>
        </div>
      ) : null}
      {flash ? <p className="grs__flash" role="status" key={flash}>{flash}</p> : null}
    </section>
  );
}
