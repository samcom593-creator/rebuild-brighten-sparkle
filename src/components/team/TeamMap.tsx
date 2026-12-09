import { useMemo, useState } from "react";
import { ArrowUp, ChevronRight, Network, Sprout, UserRound } from "lucide-react";
import { type RosterRow } from "@/lib/teamRoster";
import { activeDirectCounts, type ActivityState } from "@/lib/teamActivity";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const BUILDERS_SHOWN = 6;

/**
 * The team hierarchy, one person and their direct reports at a time.
 *
 * `stateById` (owner, 2026-12-09) is who sold or signed in over the last 60 days. With it the map shows off
 * the people who are building: anyone with an active direct report is green, the top builders sit in a row
 * at the top, and a quiet person kept only to hold a branch together is marked quiet. Without it (the
 * activity read did not load) the map draws exactly as before.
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
    const sort = (a: RosterRow, b: RosterRow) => (building.get(b.agent_id) ?? 0) - (building.get(a.agent_id) ?? 0)
      || (branches.get(b.agent_id)?.length ?? 0) - (branches.get(a.agent_id)?.length ?? 0)
      || (a.full_name ?? "").localeCompare(b.full_name ?? "") || a.agent_id.localeCompare(b.agent_id);
    const sorted = [...rows].sort(sort);
    for (const direct of branches.values()) direct.sort(sort);
    const builders = sorted.filter(person => (building.get(person.agent_id) ?? 0) > 0).slice(0, BUILDERS_SHOWN);
    return { people, branches, sorted, building, builders };
  }, [rows, stateById]);
  const selected = graph.people.get(focus) ?? graph.sorted[0];
  if (!selected) return <p>No people are on this roster yet.</p>;
  const direct = graph.branches.get(selected.agent_id) ?? [];
  const parent = graph.people.get(selected.manager_id ?? "");
  const matching = search.trim() ? graph.sorted.filter(person => person.full_name?.toLowerCase().includes(search.trim().toLowerCase())) : [];
  const change = (id: string) => { setFocus(id); setSearch(""); };
  const activeUnder = (id: string) => graph.building.get(id) ?? 0;
  const isQuiet = (id: string) => stateById !== undefined && stateById.get(id) !== undefined && stateById.get(id) !== "active";
  const selectedBuilding = activeUnder(selected.agent_id);
  return <section className="galaxy-map" aria-label="Team hierarchy">
    <header><div><Network size={20} aria-hidden="true" /><h2>Team hierarchy</h2></div>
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
    <div className="galaxy-map__field">
      {parent && parent.agent_id !== selected.agent_id && <button type="button" className="galaxy-map__parent" onClick={() => change(parent.agent_id)}><ArrowUp size={15} />Upline · {parent.full_name || "Team member"}</button>}
      <article key={selected.agent_id} className={`galaxy-map__focus${selectedBuilding > 0 ? " galaxy-map__focus--building" : ""}`}>
        <MapFace person={selected} />
        <h3>{selected.full_name || "Team member"}</h3>
        <p>{direct.length} direct {direct.length === 1 ? "report" : "reports"} in this roster</p>
        {selectedBuilding > 0 && <p className="galaxy-map__building"><Sprout size={14} aria-hidden="true" />Building · {selectedBuilding} active</p>}
        {isQuiet(selected.agent_id) && <p className="galaxy-map__quiet">Quiet for 60 days</p>}
        {selected.mtd_alp != null && Number.isFinite(Number(selected.mtd_alp)) && <strong>{dollars.format(Number(selected.mtd_alp))} posted this month</strong>}
        <button type="button" onClick={() => onOpen(selected.agent_id)}>View person <ChevronRight size={15} /></button>
      </article>
      {direct.length > 0 && <ul className="galaxy-map__branches" aria-label="Direct reports">{direct.map(person => {
        const under = activeUnder(person.agent_id);
        const quiet = isQuiet(person.agent_id);
        return <li key={person.agent_id}><button type="button" onClick={() => change(person.agent_id)}
          className={under > 0 ? "galaxy-map__branch--building" : quiet ? "galaxy-map__branch--quiet" : undefined}>
          <MapFace person={person} /><span>{person.full_name || "Team member"}
            <small>{under > 0 ? `Building · ${under} active` : quiet ? "Quiet" : `${graph.branches.get(person.agent_id)?.length ?? 0} direct`}</small></span><ChevronRight size={16} />
        </button></li>;
      })}</ul>}
    </div>
  </section>;
}

function MapFace({ person }: { person: RosterRow }) {
  const [broken, setBroken] = useState<string | null>(null);
  return person.avatar_url && broken !== person.avatar_url ? <img className="galaxy-map__face" alt="" loading="lazy" src={person.avatar_url} onError={() => setBroken(person.avatar_url)} />
    : <span className="galaxy-map__face" aria-hidden="true"><UserRound size={19} /></span>;
}
