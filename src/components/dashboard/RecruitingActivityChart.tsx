import { useId, useMemo, useState, type CSSProperties } from "react";
import { peopleFor, type ConversionPayload } from "@/lib/homeConversions";

import "./dashboard-content.css";

const DAY_MS = 86_400_000;
const ACTIVITY_SERIES = [
  { kind: "applied", label: "Applications", one: "application", many: "applications", tone: "cool" },
  { kind: "interview_booked", label: "Interviews booked", one: "interview booked", many: "interviews booked", tone: "royal" },
  { kind: "hired", label: "New hires", one: "new hire", many: "new hires", tone: "good" },
] as const;

function dayStamp(day: string | null | undefined): number | null {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const stamp = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === day ? stamp : null;
}

const dayKey = (stamp: number) => new Date(stamp).toISOString().slice(0, 10);
const dateLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
  month: "short", day: "numeric", timeZone: "UTC",
});
const weekdayLabel = (day: string) => new Date(`${day}T12:00:00Z`).toLocaleDateString("en-US", {
  weekday: "short", month: "short", day: "numeric", timeZone: "UTC",
});
/** A round axis top so the middle gridline is a whole number of people. */
const axisTop = (max: number) => max <= 4 ? Math.max(max, 2) + (Math.max(max, 2) % 2) : max <= 10 ? Math.ceil(max / 2) * 2 : max <= 50 ? Math.ceil(max / 10) * 10 : Math.ceil(max / 20) * 20;

/** Uses only the complete, already-authorized current-period rows; no event or date is inferred. */
export function buildRecruitingActivity(payload: ConversionPayload | null) {
  if (!payload?.range) return null;
  const start = dayStamp(payload.range.start);
  const selectedEnd = dayStamp(payload.range.end);
  const today = dayStamp(payload.today);
  if (start === null || selectedEnd === null || today === null || selectedEnd < start || selectedEnd - start > 366 * DAY_MS) return null;
  // A date picker can be a day ahead of the server near midnight. Future days
  // are not measured zeros; stop the graph at the server's business day.
  const end = Math.min(selectedEnd, today);
  if (end < start) return null;
  const dayCount = Math.round((end - start) / DAY_MS) + 1;
  const bucketDays = dayCount > 56 ? 7 : 1;
  const buckets = Array.from({ length: Math.ceil(dayCount / bucketDays) }, (_, i) => ({
    start: dayKey(start + i * bucketDays * DAY_MS),
    end: dayKey(Math.min(end, start + ((i + 1) * bucketDays - 1) * DAY_MS)),
  }));
  const series = ACTIVITY_SERIES.map((definition) => {
    const people = peopleFor(payload, definition.kind);
    const stamps = people.map((person) => dayStamp(person.on));
    // A known aggregate with missing dates is not a known timeline. Keep the
    // existing tile's count, but omit this series rather than silently undercount.
    const complete = stamps.every((stamp) => stamp !== null && stamp >= start && stamp <= end);
    const counts = complete ? Array<number>(buckets.length).fill(0) : null;
    if (counts) for (const stamp of stamps) counts[Math.floor((stamp! - start) / DAY_MS / bucketDays)]++;
    return { ...definition, total: people.length, counts };
  });
  return { start: dayKey(start), end: dayKey(end), bucketDays, buckets, series };
}

/**
 * Recruiting activity by day (Sam, 2026-12-08: "the recruiting activity graph still looks ass"). Three thin lines
 * over a week of single-digit counts crossed each other and read as noise. This draws what the numbers are:
 * a bar per activity per day, the day under it, the count on it, and a readout that follows the pointer.
 * Past two weeks the three bars stack into one per day so a month still fits a phone.
 * A true dated activity chart beside the existing period comparisons; never a cohort funnel.
 */
export function RecruitingActivityChart({ payload }: { payload: ConversionPayload | null }) {
  const titleId = useId();
  const descriptionId = useId();
  const chart = useMemo(() => buildRecruitingActivity(payload), [payload]);
  const [hover, setHover] = useState<number | null>(null);
  if (!payload?.range) return null;
  if (!chart) return <p className="production-chart-caption">Recruiting activity by date is unavailable for this result.</p>;

  const measured = chart.series.filter((series) => series.counts !== null);
  const n = chart.buckets.length;
  const stacked = n > 14;
  const columnTotal = (index: number) => measured.reduce((sum, series) => sum + series.counts![index], 0);
  const top = axisTop(Math.max(1, ...chart.buckets.map((_, index) => stacked
    ? columnTotal(index) : Math.max(0, ...measured.map((series) => series.counts![index])))));
  const intervalLabel = chart.bucketDays === 1 ? "By day" : "By week";
  const tableDate = (bucket: typeof chart.buckets[number]) => bucket.start === bucket.end
    ? dateLabel(bucket.start) : `${dateLabel(bucket.start)} – ${dateLabel(bucket.end)}`;
  const readoutDate = (bucket: typeof chart.buckets[number]) => bucket.start === bucket.end
    ? weekdayLabel(bucket.start) : `${dateLabel(bucket.start)} – ${dateLabel(bucket.end)}`;
  const empty = chart.series.every((series) => series.counts !== null && series.total === 0);
  const shown = Math.min(hover ?? n - 1, n - 1);
  // Every day is named up to two weeks; beyond that about eight evenly spaced dates, always including the last.
  const labelStep = n > 14 ? Math.ceil(n / 8) : 1;
  const axisLabel = (index: number) => {
    const day = chart.buckets[index].start;
    // Eight "Dec 1" labels collide on a phone; the month is named once and the rest are day numbers.
    if (n <= 5 || labelStep > 1 || index === 0 || day.endsWith("-01")) return dateLabel(day);
    return String(Number(day.slice(8)));
  };
  const columns = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` } as CSSProperties;

  return (
    <section className="recruiting-activity" aria-labelledby={titleId}>
      <div className="recruiting-activity__header">
        <div>
          <p className="dashboard-board-eyebrow">Recruiting</p>
          <h3 id={titleId}>Recruiting activity</h3>
        </div>
        <p className="production-chart-caption">{intervalLabel} · {dateLabel(chart.start)}{chart.start !== chart.end && ` – ${dateLabel(chart.end)}`}</p>
      </div>
      <div className="recruiting-activity__metrics">
        {chart.series.map((series) => (
          <div key={series.kind} data-tone={series.tone}>
            <span className="recruiting-activity__label"><span aria-hidden="true" />{series.label}</span>
            <strong>{series.total.toLocaleString()}</strong>
            {series.counts === null && <span className="production-chart-caption">Dates unavailable</span>}
          </div>
        ))}
      </div>
      {measured.length === 0 && <p className="production-chart-caption">The counts loaded, but their dates could not be verified.</p>}
      {empty && <p className="recruiting-activity__empty">No recruiting activity recorded in these dates.</p>}
      {measured.length > 0 && !empty && (
        <div className="recruiting-activity__chart" role="img" aria-labelledby={titleId} aria-describedby={descriptionId}>
          <p id={descriptionId} className="sr-only">{intervalLabel} for applications, interviews booked and new hires. Exact counts are in the table below. Missing dates are not drawn as zero.</p>
          <p className="recruiting-activity__readout" aria-hidden="true">
            <strong>{readoutDate(chart.buckets[shown])}</strong>
            {measured.map((series) => (
              <span key={series.kind} data-tone={series.tone}><b>{series.counts![shown]}</b> {series.counts![shown] === 1 ? series.one : series.many}</span>
            ))}
          </p>
          <div className="recruiting-activity__frame" aria-hidden="true">
            <span className="recruiting-activity__tick" style={{ bottom: "100%" }}>{top}</span>
            {top % 2 === 0 && <span className="recruiting-activity__tick" style={{ bottom: "50%" }}>{top / 2}</span>}
            <span className="recruiting-activity__grid" style={{ bottom: "100%" }} />
            <span className="recruiting-activity__grid" style={{ bottom: "50%" }} />
            <span className="recruiting-activity__grid recruiting-activity__grid--zero" style={{ bottom: 0 }} />
            <div className="recruiting-activity__columns" style={columns} data-mode={stacked ? "stacked" : "grouped"}>
              {chart.buckets.map((bucket, index) => (
                <div key={bucket.start} className="recruiting-activity__column" data-on={hover === index} data-dim={hover !== null && hover !== index}
                  onMouseEnter={() => setHover(index)} onMouseLeave={() => setHover(null)} onClick={() => setHover(index)}>
                  {stacked && columnTotal(index) > 0 && n <= 31 && <i style={{ bottom: `${columnTotal(index) / top * 100}%` }}>{columnTotal(index)}</i>}
                  {measured.map((series) => {
                    const count = series.counts![index];
                    return (
                      <span key={series.kind} className="recruiting-activity__bar" data-kind={series.kind} data-tone={series.tone}
                        data-empty={count === 0} style={{ height: `${count / top * 100}%`, "--i": index } as CSSProperties}>
                        {!stacked && count > 0 && <i>{count}</i>}
                      </span>
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
          <div className="recruiting-activity__axis" style={columns} aria-hidden="true">
            {chart.buckets.map((bucket, index) => (
              <span key={bucket.start} data-on={index === shown && hover !== null} data-hide={(n - 1 - index) % labelStep !== 0}>{axisLabel(index)}</span>
            ))}
          </div>
        </div>
      )}
      <p className="production-chart-caption">{stacked ? "Each bar stacks that day's three counts. " : ""}The same person can count in more than one activity.</p>
      <details className="recruiting-activity__details">
        <summary>View counts by date</summary>
        <div className="recruiting-activity__table-scroll">
          <table>
            <caption className="sr-only">Recruiting activity counts by Phoenix business date</caption>
            <thead><tr><th scope="col">{chart.bucketDays === 1 ? "Date" : "Date range"}</th>{chart.series.map((series) => <th key={series.kind} scope="col">{series.label}</th>)}</tr></thead>
            <tbody>{chart.buckets.map((bucket, index) => (
              <tr key={bucket.start}><th scope="row">{tableDate(bucket)}</th>{chart.series.map((series) => <td key={series.kind}>{series.counts?.[index] ?? "—"}</td>)}</tr>
            ))}</tbody>
          </table>
        </div>
      </details>
    </section>
  );
}
