import { useEffect, useRef } from "react";
import { Crown, Medal, PartyPopper } from "lucide-react";
import { celebrate, prefersReducedMotion } from "@/lib/celebrate";
import { getSoundReadiness, playSoundEffect } from "@/lib/soundEngine";
import { personInitials } from "@/lib/personInitials";

export interface PodiumEntry {
  id: string; name: string | null; photo?: string | null; rank: number; value: number;
}
/** Session key for the champion reveal: one show per leader per board per browser session. */
export const championSeenKey = (unit: string, id: string) => `galaxy-champion:${unit}:${id}`;

/**
 * Landing on a board crowns the #1 producer: gold burst from their place, the fanfare, a dance.
 * Once per leader per session, so a refresh never spams it; a new #1 gets their own moment.
 * Browsers hold sound until the first tap, so a locked engine plays the fanfare on that tap.
 */
function useChampionReveal(unit: string, leader: PodiumEntry | undefined, enabled: boolean) {
  const ref = useRef<HTMLButtonElement | null>(null);
  const id = leader?.rank === 1 ? leader.id : null;
  useEffect(() => {
    if (!enabled || !id || typeof window === "undefined") return;
    const key = championSeenKey(unit, id);
    try {
      if (window.sessionStorage.getItem(key)) return;
      window.sessionStorage.setItem(key, "1");
    } catch { // empty-catch-allow:session-storage-blocked
      // private mode blocks storage; the reveal still plays once for this mount
    }
    const el = ref.current;
    if (el) { el.dataset.champion = "on"; window.setTimeout(() => { if (ref.current) ref.current.dataset.champion = "done"; }, 4200); }
    const timer = window.setTimeout(() => { void celebrate("win", el); }, prefersReducedMotion() ? 0 : 650);
    let undo = () => {};
    if (getSoundReadiness() !== "ready") {
      const once = () => { playSoundEffect("fanfare"); undo(); };
      window.addEventListener("pointerdown", once, { once: true, capture: true });
      const stop = window.setTimeout(() => undo(), 15000);
      undo = () => { window.removeEventListener("pointerdown", once, true); window.clearTimeout(stop); };
    }
    return () => { window.clearTimeout(timer); undo(); };
  }, [unit, id, enabled]);
  return ref;
}

export function BoardPodium({ entries, unit, money = false, celebrateLeader = true }: { entries: PodiumEntry[]; unit: string; money?: boolean; celebrateLeader?: boolean }) {
  const leaders = entries.filter(person => person.rank <= 3 && person.value > 0).slice(0, 3);
  const championRef = useChampionReveal(unit, leaders[0], celebrateLeader);
  if (!leaders.length) return null;
  const [first, second] = leaders;
  const gap = second && first.rank === 1 ? first.value - second.value : null;
  const number = new Intl.NumberFormat("en-US", money ? { style: "currency", currency: "USD" } : {});
  return <section className="galaxy-podium" aria-label={unit + " podium"}>
    <header><Crown size={18} aria-hidden="true" /><h2>The podium</h2><span>{unit}</span></header>
    {first.rank === 1 && <p className="galaxy-podium__hooray" role="status"><PartyPopper size={16} aria-hidden="true" /><span className="font-semibold">{`Top of the board: ${first.name || "Team member"}. Hooray!`}</span></p>}
    <div className="galaxy-podium__places">{leaders.map(person => {
      const Icon = person.rank === 1 ? Crown : Medal;
      const amount = number.format(person.value);
      return <button type="button" className="galaxy-podium__place" key={person.id} data-rank={person.rank}
        ref={person.rank === 1 ? championRef : undefined}
        aria-label={`Show rank ${person.rank}, ${person.name ?? "team member"}, ${amount} ${unit}`}
        onClick={() => {
          const row = document.getElementById("galaxy-standing-" + person.id);
          if (row) { row.focus({ preventScroll: true }); row.scrollIntoView?.({ block: "center" }); }
        }}>
        <span className="galaxy-podium__rank"><Icon size={18} aria-hidden="true" /></span>
        <span className="galaxy-podium__face" aria-hidden="true">{personInitials(person.name, "—")}
          {person.photo && <img src={person.photo} alt="" loading="lazy" onLoad={e => { e.currentTarget.hidden = false; }} onError={e => { e.currentTarget.hidden = true; }} />}
        </span>
        <span className="galaxy-podium__name">{`#${person.rank} · ${person.name || "Team member"}`}</span><strong>{amount}</strong>
      </button>;
    })}</div>
    {gap !== null && gap >= 0 && <p className="galaxy-podium__chase">{gap === 0 ? "The top two are level on " + unit.toLowerCase() : number.format(gap) + " separates first and second in " + unit.toLowerCase()}.</p>}
  </section>;
}
