import { useMemo, useState, type CSSProperties } from "react";
import { ArrowUp, ChevronRight, Network, Orbit, Sprout, UserRound } from "lucide-react";
import { type RosterRow } from "@/lib/teamRoster";
import { activeDirectCounts, legTotals, type ActivityState } from "@/lib/teamActivity";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const BUILDERS_SHOWN = 6;
const INNER_RING = 8;
const ORBIT_MAX = 22;

/**
 * The team map as a galaxy (owner, 2026-12-09): "instead of ... all in one line, I want it to be like
 * almost like a galaxy format of this circle, this is their galaxy ... so I can start to see how my legs
 * are building out."
 *
 * One person is the sun in the middle. Their direct reports orbit them; each planet's size is how many
 * active people sit in that whole leg, a green planet is building (has active direct reports), a dim one is
 * quiet. Tap a planet to fly into that leg's galaxy; "Upline" flies back out. Under the orbit, "Legs" lists
 * the same people as bars, biggest leg first, with the leg's people and month-to-date premium.
 *
 * `stateById` is who sold in the last 60 days or was on the site in the last 14. Without it (the activity
 * read did not load) the map draws without green, quiet or leg activity, exactly as the roster says.
 */
export function TeamMap({ rows, onOpen, stateById }: { rows: RosterRow[]; onOpen: (id: string) => void; stateById?: ReadonlyMap<string, ActivityState> }) {
  const [focus, setFocus] = useState("");
  const [search, setSearch] = useState("");
  const graph = useMemo(() => {
    const people = new Map(rows.map(person => [person.agent_id, person]));
    const branches = new Map<string, RosterRow[]>();
    for (const person of rows) {
      const parent = person.manager_id;
      if (!parent || parent === person.agent_id || !people.has(parent)) continue;
      const direct = branches.get(parent) ?? [];
      direct.push(person);
      branches.set(parent, direct);
    }
    const building = stateById ? activeDirectCounts(rows, stateById) : new Map<string, number>();
    const legs = legTotals(rows, stateById);
    const legOf = (id: string) => legs.get(id) ?? { people: 1, active: 0, alp: 0 };
    const sort = (a: RosterRow, b: RosterRow) => (building.get(b.agent_id) ?? 0) - (building.get(a.agent_id) ?? 0)
      || legOf(b.agent_id).active - legOf(a.agent_id).active
      || legOf(b.agent_id).people - legOf(a.agent_id).people
      || (a.full_name ?? "").localeCompare(b.full_name ?? "") || a.agent_id.localeCompare(b.agent_id);
    const sorted = [...rows].sort(sort);
    for (const direct of branches.values()) direct.sort(sort);
    const builders = sorted.filter(person => (building.get(person.agent_id) ?? 0) > 0).slice(0, BUILDERS_SHOWN);
    // The galaxy opens on the top of the tree: the person at the root of the biggest team on this roster.
    const roots = rows.filter(person => !person.manager_id || person.manager_id === person.agent_id || !people.has(person.manager_id));
    const home = [...roots].sort((a, b) => legOf(b.agent_id).people - legOf(a.agent_id).people || sort(a, b))[0] ?? sorted[0];
    return { people, branches, sorted, building, builders, legOf, home };
  }, [rows, stateById]);
  const selected = graph.people.get(focus) ?? graph.home;
  if (!selected) return <p>No people are on this roster yet.</p>;
  const direct = graph.branches.get(selected.agent_id) ?? [];
  const parent = graph.people.get(selected.manager_id ?? "");
  const matching = search.trim() ? graph.sorted.filter(person => person.full_name?.toLowerCase().includes(search.trim().toLowerCase())) : [];
  const change = (id: string) => { setFocus(id); setSearch(""); };
  const activeUnder = (id: string) => graph.building.get(id) ?? 0;
  const isQuiet = (id: string) => stateById !== undefined && stateById.get(id) !== undefined && stateById.get(id) !== "active";
  const selectedBuilding = activeUnder(selected.agent_id);
  const galaxy = graph.legOf(selected.agent_id);
  const planets = direct.slice(0, ORBIT_MAX);
  const biggestLeg = Math.max(1, ...direct.map(person => stateById ? graph.legOf(person.agent_id).active : graph.legOf(person.agent_id).people));
  const legSize = (id: string) => stateById ? graph.legOf(id).active : graph.legOf(id).people;
  const status = (person: RosterRow) => {
    const under = activeUnder(person.agent_id);
    if (under > 0) return `Building · ${under} active`;
    if (isQuiet(person.agent_id)) return "Quiet";
    const directs = graph.branches.get(person.agent_id)?.length ?? 0;
    if (directs > 0) return `${directs} direct`;
    const mtd = Number(person.mtd_alp);
    return Number.isFinite(mtd) && mtd > 0 ? `${dollars.format(mtd)} this month` : "No team yet";
  };
  return <section className="galaxy-map" aria-label="Team hierarchy">
    <header><div><Network size={20} aria-hidden="true" /><h2>Team galaxy</h2></div>
      <label><span className="sr-only">Find someone on the team map</span><input type="search" placeholder="Find a teammate" value={search} onChange={e => setSearch(e.target.value)} /></label>
    </header>
    {graph.builders.length > 0 && <div className="galaxy-map__builders" aria-label="People building a team">
      <strong><Sprout size={15} aria-hidden="true" />Building</strong>
      {graph.builders.map(person => <button type="button" key={person.agent_id} onClick={() => change(person.agent_id)} aria-pressed={person.agent_id === selected.agent_id}>
        {person.full_name || "Team member"}<span>{activeUnder(person.agent_id)} active</span>
      </button>)}
    </div>}
    {search.trim() && <div className="galaxy-map__results">{matching.length ? matching.map(person =>
      <button type="button" key={person.agent_id} onClick={() => change(person.agent_id)}>{person.full_name || "Team member"}</button>) : <p>No matching teammates.</p>}</div>}
    <div className="galaxy-orbit__wrap">
      <div className="galaxy-orbit__controls">
        {parent && parent.agent_id !== selected.agent_id && <button type="button" className="galaxy-map__parent" onClick={() => change(parent.agent_id)}><ArrowUp size={15} />Upline · {parent.full_name || "Team member"}</button>}
        <button type="button" className="galaxy-map__parent" onClick={() => onOpen(selected.agent_id)}>View person <ChevronRight size={15} /></button>
      </div>
      <div className={`galaxy-orbit${planets.length > INNER_RING ? " galaxy-orbit--two" : ""}`} data-count={planets.length}>
        <span className="galaxy-orbit__ring galaxy-orbit__ring--inner" aria-hidden="true" />
        {planets.length > INNER_RING && <span className="galaxy-orbit__ring galaxy-orbit__ring--outer" aria-hidden="true" />}
        <article key={selected.agent_id} className={`galaxy-map__focus galaxy-orbit__sun${selectedBuilding > 0 ? " galaxy-map__focus--building" : ""}`}>
          <MapFace person={selected} />
          <h3>{selected.full_name || "Team member"}</h3>
          <p>{galaxy.people - 1} in this galaxy{stateById ? ` · ${Math.max(0, galaxy.active - (stateById.get(selected.agent_id) === "active" ? 1 : 0))} active` : ""}</p>
          {selectedBuilding > 0 && <p className="galaxy-map__building"><Sprout size={14} aria-hidden="true" />Building · {selectedBuilding} active</p>}
          {isQuiet(selected.agent_id) && <p className="galaxy-map__quiet">Quiet</p>}
          {galaxy.alp > 0 && <strong>{dollars.format(galaxy.alp)} this month</strong>}
        </article>
        {planets.length > 0 && <ul className="galaxy-orbit__planets" aria-label="Direct reports">{planets.map((person, index) => {
          const inner = planets.length <= INNER_RING || index < INNER_RING;
          const ringCount = planets.length <= INNER_RING ? planets.length : inner ? INNER_RING : planets.length - INNER_RING;
          const slot = inner ? index : index - INNER_RING;
          const angle = (360 / ringCount) * slot + (inner ? -90 : -90 + 180 / ringCount);
          const size = 0.35 + 0.65 * Math.sqrt(legSize(person.agent_id) / biggestLeg);
          const under = activeUnder(person.agent_id);
          const quiet = isQuiet(person.agent_id);
          const style = { "--angle": `${angle}deg`, "--size": size.toFixed(3) } as CSSProperties;
          return <li key={person.agent_id} style={style} className={inner ? "galaxy-orbit__slot" : "galaxy-orbit__slot galaxy-orbit__slot--outer"}>
            <button type="button" onClick={() => change(person.agent_id)}
              className={under > 0 ? "galaxy-map__branch--building" : quiet ? "galaxy-map__branch--quiet" : undefined}>
              <MapFace person={person} /><span>{person.full_name || "Team member"}<small>{status(person)}</small></span>
            </button>
          </li>;
        })}</ul>}
      </div>
      {direct.length > ORBIT_MAX && <p className="galaxy-legs__empty">{direct.length - ORBIT_MAX} more in the legs below.</p>}
      {direct.length > 0 ? <ol className="galaxy-legs" aria-label="Legs">
        <li className="galaxy-legs__title"><Orbit size={15} aria-hidden="true" />Legs, biggest first</li>
        {direct.map(person => {
          const leg = graph.legOf(person.agent_id);
          const width = Math.max(4, Math.round(100 * legSize(person.agent_id) / biggestLeg));
          return <li key={person.agent_id}>
            <button type="button" onClick={() => change(person.agent_id)} className={activeUnder(person.agent_id) > 0 ? "galaxy-legs--building" : isQuiet(person.agent_id) ? "galaxy-legs--quiet" : undefined}>
              <span className="galaxy-legs__name">{person.full_name || "Team member"}</span>
              <span className="galaxy-legs__bar" aria-hidden="true"><span style={{ width: `${width}%` }} /></span>
              <span className="galaxy-legs__nums">{stateById ? `${leg.active} active · ` : ""}{leg.people} {leg.people === 1 ? "person" : "people"}{leg.alp > 0 ? ` · ${dollars.format(leg.alp)}` : ""}</span>
            </button>
          </li>;
        })}
      </ol> : <p className="galaxy-legs__empty">No one under {selected.full_name || "this person"} yet.</p>}
    </div>
  </section>;
}

function MapFace({ person }: { person: RosterRow }) {
  const [broken, setBroken] = useState<string | null>(null);
  return person.avatar_url && broken !== person.avatar_url ? <img className="galaxy-map__face" alt="" loading="lazy" src={person.avatar_url} onError={() => setBroken(person.avatar_url)} />
    : <span className="galaxy-map__face" aria-hidden="true"><UserRound size={19} /></span>;
}
