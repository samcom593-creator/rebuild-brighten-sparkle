import { useState, useId } from "react";
import { campaignLabel, type PickupCounts, type PickupDay } from "@/lib/galaxyDialer";
import "@/styles/galaxy-dialer-pickup.css";

const count = new Intl.NumberFormat("en-US");
function ratio(row: PickupCounts): number {
  return row.attempts ? (row.live ?? 0) / row.attempts : 0;
}
function pickupRate(row: PickupCounts): string {
  return row.attempts ? `${(ratio(row) * 100).toFixed(1)}%` : "—";
}

export function VeteransPickupReport({ reports, waitsOverMinute }: {
  reports?: Record<string, PickupDay> | null;
  waitsOverMinute?: number | null;
}) {
  const heading = useId();
  const [dayIndex, setDayIndex] = useState(0);
  const [group, setGroup] = useState<"queues" | "hours">("queues");
  const [rank, setRank] = useState<"attempts" | "pickups" | "rate">("attempts");
  const days = Object.values(reports ?? {}).sort((a, b) => b.day.localeCompare(a.day));
  const report = days[dayIndex] ?? days[0];
  const total = report?.total;
  const rows = Object.entries(report?.[group] ?? {}).sort(([a, x], [b, y]) => group === "hours" ? a.localeCompare(b)
    : ((rank === "rate" ? ratio(y) - ratio(x) : rank === "pickups" ? (y.live ?? 0) - (x.live ?? 0) : 0)
      || (y.attempts ?? 0) - (x.attempts ?? 0) || a.localeCompare(b)));

  return (
    <section className="gpr" aria-labelledby={heading}>
      <header className="gpr__bar">
        <h2 id={heading}>Veterans pickup rate</h2>
        {days.length > 1 ? (
          <label>Day <select value={dayIndex} onChange={(event) => setDayIndex(Number(event.currentTarget.value))}>
            {days.map((day, index) => <option key={day.day} value={index}>{index === 0 ? "Today" : "Yesterday"} · {day.day.slice(5)}</option>)}
          </select></label>
        ) : null}
      </header>
      {total ? (
        <>
          <dl className="gpr__metrics">
            <div><dt>Live pickup rate</dt><dd>{pickupRate(total)}</dd></div>
            <div><dt>Auto attempts</dt><dd>{count.format(total.attempts ?? 0)}</dd></div>
            <div><dt>Live pickups</dt><dd>{count.format(total.live ?? 0)}</dd></div>
            <div><dt>Voicemails</dt><dd>{count.format(total.vm ?? 0)}</dd></div>
            <div><dt>No answer / busy</dt><dd>{count.format(total.na ?? 0)}</dd></div>
            <div><dt>Dropped calls</dt><dd>{count.format(total.drop ?? 0)}</dd></div>
            {waitsOverMinute != null ? <div><dt>Ready 1 min+ now</dt><dd>{count.format(waitsOverMinute)}</dd></div> : null}
          </dl>
          <p className="gpr__note">Live pickups are agent-recorded contacts divided by automatic attempts. Hours are Phoenix time.</p>
          {rows.length ? (
            <>
              <div className="gpr__bar">
                <label>Breakdown <select value={group} onChange={(event) => setGroup(event.currentTarget.value === "hours" ? "hours" : "queues")}>
                  <option value="queues">By queue</option><option value="hours">By hour</option>
                </select></label>
                {group === "queues" ? <label>Rank by <select value={rank} onChange={(event) => setRank(event.currentTarget.value as typeof rank)}>
                  <option value="attempts">Attempts</option><option value="pickups">Live pickups</option><option value="rate">Pickup rate</option>
                </select></label> : null}
              </div>
              <div className="gpr__table-wrap">
                <table aria-label={group === "queues" ? "Pickups by Veterans queue" : "Pickups by Phoenix hour"}>
                  <thead><tr><th scope="col">{group === "queues" ? "Queue" : "Hour"}</th><th scope="col">Attempts</th><th scope="col">Live</th><th scope="col">Rate</th></tr></thead>
                  <tbody>{rows.map(([key, row]) => (
                    <tr key={key}><th scope="row">{group === "hours" ? key : campaignLabel(key)}</th>
                      <td>{count.format(row.attempts ?? 0)}</td><td>{count.format(row.live ?? 0)}</td><td>{pickupRate(row)}</td></tr>
                  ))}</tbody>
                </table>
              </div>
            </>
          ) : <p className="gpr__note">No automatic Veterans attempts on this day yet.</p>}
        </>
      ) : <p className="gpr__note" role="status">The pickup-rate report hasn’t refreshed yet.</p>}
    </section>
  );
}
