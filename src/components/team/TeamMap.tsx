import { useMemo, useState, type CSSProperties } from "react";
import { ArrowUp, ChevronRight, Network, Orbit, Sparkles, Sprout, UserRound } from "lucide-react";
import { CountUp } from "@/components/ui/delight/CountUp";
import { type RosterRow } from "@/lib/teamRoster";
import { activeDirectCounts, legTotals, type ActivityState } from "@/lib/teamActivity";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const BUILDERS_SHOWN = 6;
const INNER_RING = 8;
const ORBIT_MAX = 22;
const MOONS_MAX = 6;
const RINGED_AT = 5; // a leg this big (people) wears a ring
const NEW_DAYS = 30;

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
 *
 * Planets (owner, 2026-12-10): "the bigger one should be bigger, as well as production. Each head should be on top
 * of it ... everyone should only see their galaxy ... animating to see your galaxy grow." Each planet's size is its
 * leg's people AND its month's premium (biggest on the inner ring), the person's head sits on top of their planet,
 * their own recruits circle it as moons, a leg of five or more wears a ring, and anyone who joined in the last 30
 * days pings as new. The map opens on the viewer (`homeId`) and never flies above them; the roster read already
 * limits an agent to themselves and their downline.
 */
export function TeamMap({ rows, onOpen, stateById, homeId }: { rows: RosterRow[]; onOpen: (id: string) => void; stateById?: ReadonlyMap<string, ActivityState>; homeId?: string | null }) {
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
    // The viewer's own galaxy first (Sam 12-10: "everyone should only see their galaxy"); the biggest root only when
    // the viewer is not on this map (a VA account, or a viewer the activity filter left out).
    const home = (homeId ? people.get(homeId) : undefined)
      ?? [...roots].sort((a, b) => legOf(b.agent_id).people - legOf(a.agent_id).people || sort(a, b))[0] ?? sorted[0];
    return { people, branches, sorted, building, builders, legOf, home };
  }, [rows, stateById, homeId]);
  const selected = graph.people.get(focus) ?? graph.home;
  if (!selected) return <p>No people are on this roster yet.</p>;
  const direct = graph.branches.get(selected.agent_id) ?? [];
  const parent = selected.agent_id === graph.home?.agent_id ? undefined : graph.people.get(selected.manager_id ?? "");
  const matching = search.trim() ? graph.sorted.filter(person => person.full_name?.toLowerCase().includes(search.trim().toLowerCase())) : [];
  const change = (id: string) => { setFocus(id); setSearch(""); };
  const activeUnder = (id: string) => graph.building.get(id) ?? 0;
  const isQuiet = (id: string) => stateById !== undefined && stateById.get(id) !== undefined && stateById.get(id) !== "active";
  const selectedBuilding = activeUnder(selected.agent_id);
  const galaxy = graph.legOf(selected.agent_id);
  const biggestLeg = Math.max(1, ...direct.map(person => stateById ? graph.legOf(person.agent_id).active : graph.legOf(person.agent_id).people));
  const legSize = (id: string) => stateById ? graph.legOf(id).active : graph.legOf(id).people;
  // Planet weight: the leg's people and the leg's premium this month, each against the biggest leg here (square
  // root, so area tracks the number). No premium anywhere: people alone.
  const biggestAlp = Math.max(0, ...direct.map(person => graph.legOf(person.agent_id).alp));
  const weight = (id: string) => {
    const team = Math.sqrt(legSize(id) / biggestLeg);
    const money = biggestAlp > 0 ? Math.sqrt(Math.max(0, graph.legOf(id).alp) / biggestAlp) : team;
    return 0.55 * team + 0.45 * money;
  };
  const planets = [...direct].sort((a, b) => weight(b.agent_id) - weight(a.agent_id)).slice(0, ORBIT_MAX);
  const growth = joinedThisMonth(selected.agent_id, graph.branches);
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
        {nameOf(person)}<span>{activeUnder(person.agent_id)} active</span>
      </button>)}
    </div>}
    {search.trim() && <div className="galaxy-map__results">{matching.length ? matching.map(person =>
      <button type="button" key={person.agent_id} onClick={() => change(person.agent_id)}>{nameOf(person)}</button>) : <p>No matching teammates.</p>}</div>}
    <div className="galaxy-orbit__wrap">
      <div className="galaxy-orbit__controls">
        {parent && parent.agent_id !== selected.agent_id && <button type="button" className="galaxy-map__parent" onClick={() => change(parent.agent_id)}><ArrowUp size={15} />Upline · {nameOf(parent)}</button>}
        <button type="button" className="galaxy-map__parent" onClick={() => onOpen(selected.agent_id)}>View person <ChevronRight size={15} /></button>
      </div>
      <dl className="galaxy-orbit__stats" aria-label="This galaxy">
        <div><dt>People</dt><dd><CountUp value={galaxy.people} /></dd></div>
        {stateById && galaxy.active !== galaxy.people && <div><dt>Active</dt><dd><CountUp value={galaxy.active} /></dd></div>}
        <div className="galaxy-orbit__stat--money"><dt>This month</dt><dd><CountUp value={Math.round(galaxy.alp)} format={n => dollars.format(n)} /></dd></div>
        <div className={growth > 0 ? "galaxy-orbit__stat--growing" : undefined}><dt>New this month</dt><dd>{growth > 0 && <Sparkles size={14} aria-hidden="true" />}+<CountUp value={growth} /></dd></div>
      </dl>
      <div className={`galaxy-orbit${planets.length > INNER_RING ? " galaxy-orbit--two" : ""}`} data-count={planets.length}>
        <span className="galaxy-orbit__ring galaxy-orbit__ring--inner" aria-hidden="true" />
        {planets.length > INNER_RING && <span className="galaxy-orbit__ring galaxy-orbit__ring--outer" aria-hidden="true" />}
        <article key={selected.agent_id} className={`galaxy-map__focus galaxy-orbit__sun${selectedBuilding > 0 ? " galaxy-map__focus--building" : ""}`}>
          <MapFace person={selected} />
          <h3>{nameOf(selected)}</h3>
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
          const size = Math.min(1, Math.max(0, weight(person.agent_id)));
          const under = activeUnder(person.agent_id);
          const quiet = isQuiet(person.agent_id);
          const leg = graph.legOf(person.agent_id);
          const moons = Math.min(MOONS_MAX, graph.branches.get(person.agent_id)?.length ?? 0);
          const fresh = isNew(person.created_at);
          const style = { "--angle": `${angle}deg`, "--size": size.toFixed(3), "--i": index, "--moons": moons } as CSSProperties;
          const tone = under > 0 ? "galaxy-map__branch--building" : quiet ? "galaxy-map__branch--quiet" : leg.alp > 0 ? "galaxy-planet--earning" : "";
          return <li key={person.agent_id} style={style} className={inner ? "galaxy-orbit__slot" : "galaxy-orbit__slot galaxy-orbit__slot--outer"}>
            <button type="button" onClick={() => change(person.agent_id)}
              className={["galaxy-planet", tone, leg.people >= RINGED_AT ? "galaxy-planet--ringed" : "", fresh ? "galaxy-planet--new" : ""].filter(Boolean).join(" ")}>
              <span className="galaxy-planet__body" aria-hidden="true">
                {moons > 0 && <span className="galaxy-planet__moons">{Array.from({ length: moons }, (_, m) => <i key={m} style={{ "--m": m } as CSSProperties} />)}</span>}
              </span>
              <MapFace person={person} />
              <span className="galaxy-planet__label"><span className="galaxy-planet__name">{nameOf(person)}</span><small>{status(person)}</small>{leg.alp > 0 && <b>{dollars.format(leg.alp)}</b>}</span>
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
              <span className="galaxy-legs__name">{nameOf(person)}</span>
              <span className="galaxy-legs__bar" aria-hidden="true"><span style={{ width: `${width}%` }} /></span>
              <span className="galaxy-legs__nums">{stateById ? `${leg.active} active · ` : ""}{leg.people} {leg.people === 1 ? "person" : "people"}{leg.alp > 0 ? ` · ${dollars.format(leg.alp)}` : ""}</span>
            </button>
          </li>;
        })}
      </ol> : <p className="galaxy-legs__empty">No one under {selected.full_name || "this person"} yet.</p>}
    </div>
  </section>;
}

/** A name typed as an email address shows only the part before the @ (the map had "armarion04@gmail.com"). */
function nameOf(person: RosterRow) {
  const name = person.full_name?.trim();
  if (!name) return "Team member";
  return name.includes("@") && !name.includes(" ") ? name.slice(0, name.indexOf("@")) : name;
}

function isNew(createdAt: string | null | undefined, now = Date.now()) {
  const at = createdAt ? Date.parse(createdAt) : NaN;
  return Number.isFinite(at) && now - at >= 0 && now - at < NEW_DAYS * 86_400_000;
}

/** People in this galaxy (not the sun) who joined since the 1st of this month. */
function joinedThisMonth(rootId: string, branches: ReadonlyMap<string, RosterRow[]>, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  let count = 0;
  const seen = new Set([rootId]);
  const stack = [...(branches.get(rootId) ?? [])];
  while (stack.length) {
    const person = stack.pop()!;
    if (seen.has(person.agent_id)) continue;
    seen.add(person.agent_id);
    const at = person.created_at ? Date.parse(person.created_at) : NaN;
    if (Number.isFinite(at) && at >= start) count += 1;
    stack.push(...(branches.get(person.agent_id) ?? []));
  }
  return count;
}

function MapFace({ person }: { person: RosterRow }) {
  const [broken, setBroken] = useState<string | null>(null);
  return person.avatar_url && broken !== person.avatar_url ? <img className="galaxy-map__face" alt="" loading="lazy" src={person.avatar_url} onError={() => setBroken(person.avatar_url)} />
    : <span className="galaxy-map__face" aria-hidden="true"><UserRound size={19} /></span>;
}
