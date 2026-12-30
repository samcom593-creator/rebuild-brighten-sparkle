import { Crown, Medal, PartyPopper } from "lucide-react";
import { personInitials } from "@/lib/personInitials";

export interface PodiumEntry {
  id: string; name: string | null; photo?: string | null; rank: number; value: number;
}
/**
 * The podium is a static read of the board. Motion on it is earned by a real win event (a posted deal fires
 * DealCelebration); landing on the page fires nothing.
 */
export function BoardPodium({ entries, unit, money = false }: { entries: PodiumEntry[]; unit: string; money?: boolean }) {
  const leaders = entries.filter(person => person.rank <= 3 && person.value > 0).slice(0, 3);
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
