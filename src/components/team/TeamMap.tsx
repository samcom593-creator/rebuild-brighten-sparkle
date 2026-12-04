import { useMemo, useState } from "react";
import { ArrowUp, ChevronRight, Network, UserRound } from "lucide-react";
import { type RosterRow } from "@/lib/teamRoster";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

export function TeamMap({ rows, onOpen }: { rows: RosterRow[]; onOpen: (id: string) => void }) {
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
    const sort = (a: RosterRow, b: RosterRow) => (branches.get(b.agent_id)?.length ?? 0) - (branches.get(a.agent_id)?.length ?? 0)
      || (a.full_name ?? "").localeCompare(b.full_name ?? "") || a.agent_id.localeCompare(b.agent_id);
    const sorted = [...rows].sort(sort);
    for (const direct of branches.values()) direct.sort(sort);
    return { people, branches, sorted };
  }, [rows]);
  const selected = graph.people.get(focus) ?? graph.sorted[0];
  if (!selected) return <p>No people are on this roster yet.</p>;
  const direct = graph.branches.get(selected.agent_id) ?? [];
  const parent = graph.people.get(selected.manager_id ?? "");
  const matching = search.trim() ? graph.sorted.filter(person => person.full_name?.toLowerCase().includes(search.trim().toLowerCase())) : [];
  const change = (id: string) => { setFocus(id); setSearch(""); };
  return <section className="galaxy-map" aria-label="Team hierarchy">
    <header><div><Network size={20} aria-hidden="true" /><h2>Team hierarchy</h2></div>
      <label><span className="sr-only">Find someone on the team map</span><input type="search" placeholder="Find a teammate" value={search} onChange={e => setSearch(e.target.value)} /></label>
    </header>
    {search.trim() && <div className="galaxy-map__results">{matching.length ? matching.map(person =>
      <button type="button" key={person.agent_id} onClick={() => change(person.agent_id)}>{person.full_name || "Team member"}</button>) : <p>No matching teammates.</p>}</div>}
    <div className="galaxy-map__field">
      {parent && parent.agent_id !== selected.agent_id && <button type="button" className="galaxy-map__parent" onClick={() => change(parent.agent_id)}><ArrowUp size={15} />Upline · {parent.full_name || "Team member"}</button>}
      <article key={selected.agent_id} className="galaxy-map__focus">
        <MapFace person={selected} />
        <h3>{selected.full_name || "Team member"}</h3>
        <p>{direct.length} direct {direct.length === 1 ? "report" : "reports"} in this roster</p>
        {selected.mtd_alp != null && Number.isFinite(Number(selected.mtd_alp)) && <strong>{dollars.format(Number(selected.mtd_alp))} posted this month</strong>}
        <button type="button" onClick={() => onOpen(selected.agent_id)}>View person <ChevronRight size={15} /></button>
      </article>
      {direct.length > 0 && <ul className="galaxy-map__branches" aria-label="Direct reports">{direct.map(person =>
        <li key={person.agent_id}><button type="button" onClick={() => change(person.agent_id)}>
          <MapFace person={person} /><span>{person.full_name || "Team member"}<small>{graph.branches.get(person.agent_id)?.length ?? 0} direct</small></span><ChevronRight size={16} />
        </button></li>)}</ul>}
    </div>
  </section>;
}

function MapFace({ person }: { person: RosterRow }) {
  const [broken, setBroken] = useState<string | null>(null);
  return person.avatar_url && broken !== person.avatar_url ? <img className="galaxy-map__face" alt="" loading="lazy" src={person.avatar_url} onError={() => setBroken(person.avatar_url)} />
    : <span className="galaxy-map__face" aria-hidden="true"><UserRound size={19} /></span>;
}
