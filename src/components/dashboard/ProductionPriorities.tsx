import { useState } from "react";
import { Link } from "react-router-dom";
import { productionPriorities, type OwnerProductionWorklist } from "@/lib/ownerProductionWorklist";
import { ProductionFollowUpEditor } from "./ProductionFollowUpEditor";

const lanes = ["Needs ownership", "Act today", "Scheduled", "At goal"] as const;
type Lane = typeof lanes[number];

export function ProductionPriorities({ data }: { data: OwnerProductionWorklist }) {
  const [selected, select] = useState<Lane | null>(null);
  const [search, setSearch] = useState("");
  const [limit, setLimit] = useState(5);
  const items = productionPriorities(data);
  const wins = data.production_degraded ? [] : data.producers_at_goal ?? [];
  const count = (lane: Lane) => lane === "At goal" ? wins.length : items.filter(i => i.lane === lane).length;
  const active = selected ?? lanes.find(count) ?? "Act today";
  const match = (value: string) => value.toLowerCase().includes(search.trim().toLowerCase());
  const rows = items.filter(i => i.lane === active && match(i.person.name + " " + (i.person.manager_name ?? "")));
  const leaders = wins.filter(p => match(p.name));
  const total = active === "At goal" ? leaders.length : rows.length;
  return (
    <section className="space-y-3 rounded-xl border border-primary/30 bg-card p-4" aria-label="Production priorities">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-bold uppercase tracking-widest text-primary">Hold the standard</p>
          <h2 className="text-xl font-bold">Next moves</h2>
        </div>
        <input className="min-h-11 w-full rounded-lg border bg-background px-3 text-sm sm:w-56" aria-label="Filter priorities"
          placeholder={active === "At goal" ? "Find producer" : "Agent or manager"} value={search}
          onChange={e => { setSearch(e.target.value); setLimit(5); }} />
      </div>
      <p className="text-xs text-muted-foreground">Selected worklist and carryovers · Checkpoints stay visible until verified, even after scheduling.</p>
      {data.production_degraded && <p role="status">Production is delayed. Confirm deals before coaching.</p>}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {lanes.map(lane => <button key={lane} aria-pressed={active === lane}
          className="rounded-lg border p-2 text-left text-xs font-semibold transition-colors aria-pressed:border-primary aria-pressed:bg-primary/10"
          onClick={() => { select(lane); setSearch(""); setLimit(5); }}>
          <span className="block text-xl tabular-nums">{lane === "At goal" && (data.production_degraded || !data.producers_at_goal) ? "—" : count(lane)}</span>{lane}
        </button>)}
      </div>
      {active === "At goal" ? leaders.slice(0, limit).map(p =>
        <p key={p.agent_id} className="flex justify-between gap-2 border-t pt-2 text-sm"><strong>{p.name}</strong>{p.deals_today} deals today</p>
      ) : rows.slice(0, limit).map(({ person, action, detail, href, due, checkpoint }) =>
        <article key={person.agent_id} className="space-y-1 border-t pt-3 text-sm">
          <strong>{person.name}</strong> · {person.manager_name || "Manager needed"}
          <p className="text-muted-foreground">{detail}{checkpoint && " · Checkpoint " + checkpoint}{due && " · Follow-up " + due}</p>
          {person.follow_up_note && <p className="break-words">{person.follow_up_note}</p>}
          <Link className="inline-flex min-h-11 items-center font-semibold text-primary underline" to={href}>{action}</Link>
          <ProductionFollowUpEditor id={person.agent_id} name={person.name} today={data.today} due={due} note={person.follow_up_note} />
        </article>)}
      {!total && <p className="text-sm text-muted-foreground">No matching records in this view.</p>}
      {total > limit && <button className="min-h-11 text-sm font-semibold text-primary" onClick={() => setLimit(limit + 10)}>Show more ({total - limit})</button>}
    </section>
  );
}
