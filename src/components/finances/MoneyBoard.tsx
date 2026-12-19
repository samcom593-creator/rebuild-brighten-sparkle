/**
 * Money board (Sam, 2026-12-08): the top of Finances. "Way more aggressive... calculate direct commissions,
 * overrides... a different chart they can click to show after chargebacks... change the date from month with a
 * monthly average income, year, day, and per hour... how agents are getting paid."
 *
 * One server call (galaxy_money_board) returns every earning line; src/lib/moneyBoard.ts buckets them, so the
 * hour, day, month and year views and the gross / after-chargebacks switch always add up to the same lines.
 * Licensed with an Ethos contract: own deals at the contract rate plus first-hop overrides. Unlicensed or no
 * Ethos contract: $100 a deal once the policy pays, with what the same deals would have paid licensed.
 * The surface is dark in both themes on purpose: it is built to be screenshotted.
 *
 * Advance terms (Sam, 2026-12-09): every amount is what a deal pays when it posts plus the later months as they
 * arrive. The advance length reaches this page only for the owner (agent.advanceMonths); with it the page
 * spells the formula out. Without it (every agent, every manager) nothing here may name the advance or its
 * length: "Don't tell them they're on 6 month advance."
 *
 * Full-year headline (Sam, 2026-12-09, later the same day): "give it an option to show what the full amount is,
 * and then in smaller text put the advance ... publicly should show the full year, because that's what they're
 * gonna make." Every big figure, chart, average and pace on this page is the full first year of the deals
 * (fullYearRows); the small "Advance $X" under the main figures is what the same deals pay up front plus later
 * months as they land. Only the owner's panels below the top board may say the advance length.
 *
 * Positive framing (Sam, 2026-12-18): an agent's board shows what they earned and what they can earn. No
 * contract percentages, no red chargeback or "left on the table" tiles, no lost-policy rows, no red down-trend
 * styling and no "$0". Agents keep the one action that fixes a real problem (Policies to save). Admins (full)
 * and the owner keep every figure.
 */
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { MoneyComparison } from "./MoneyComparison";
import { netMovement } from "@/lib/productionCoach";
import { Link } from "react-router-dom";
import { AlertTriangle, ChevronLeft, ChevronRight, Clock, Flame, GraduationCap, ShieldAlert, ShieldCheck, Target, TrendingUp, Users, Wallet, Zap } from "lucide-react";
import { CountUp } from "@/components/ui/delight/CountUp";
import { APEX_BRAND } from "@/config/brand";
import { CONTRACTING_PROFILE_PATH } from "@/lib/contractingLinks";
import { moneyRpc, useMoneyBoard } from "@/hooks/useMoneyBoard";
import { useAuth } from "@/hooks/useAuth";
import { cn } from "@/lib/utils";
import {
  WORK_HOURS_PER_DAY, advanceText, amountOf, averageFor, fullYearOf, fullYearRows, bucketValue, canShift, monthStart, overridesByReport, overridesBySeller,
  longDay, paceSeries, periodFor, priorPeriod, rateFor, seriesFor, shiftAnchor, shortClient, shortDay, totalsBetween, usd, usdCents, usdCompact,
  type MoneyBoardData, type MoneyBucket, type MoneyMode, type MoneyPace, type MoneyPacePoint, type MoneyView, NO_NAME
} from "@/lib/moneyBoard";
import "./money-board.css";

export type MoneyExtras = {
  ok: boolean;
  chargebacks: { outstanding: number; outstanding_count: number; covered: number; covered_count: number };
  at_risk: { lapse_pending: number; exposure: number };
  deals: { pending: number; at_risk: number; active: number; lapsed: number; pending_ap: number };
};

const VIEWS: Array<{ id: MoneyView; label: string }> = [
  { id: "hour", label: "Per hour" }, { id: "day", label: "Day" }, { id: "month", label: "Month" }, { id: "year", label: "Year" },
];
const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const perHourText = (n: number) => `${usd(n)}/hr`;

/** Stacked bars (own deals, overrides, chargebacks below the line) with the total drawn across them. */
export function MoneyTrendChart({ buckets, view, mode, selectedKey, up, onSelect, referral = false, full = true }: {
  buckets: MoneyBucket[]; view: MoneyView; mode: MoneyMode; selectedKey: string | null; up: boolean;
  onSelect: (bucket: MoneyBucket) => void; referral?: boolean;
  /** Without it (agents) an empty bar reads as a dash, never "$0". */
  full?: boolean;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const n = buckets.length;
  const vals = useMemo(() => buckets.map((b) => {
    // The hour view plots each month's rate: its money over its full-time hours (the month in progress: last 30 days).
    const t = view === "hour" ? b.rate.totals : b.totals;
    const k = view === "hour" ? 1 / b.rate.hours : 1;
    // Gold: your own deals (referrals still waiting on payout). Green: overrides (referrals paid out).
    const d = (t.direct + t.referralPending) * k;
    const o = (t.override + t.referral) * k;
    const cb = mode === "net" ? t.chargebacks * k : 0;
    return { d, o, cb, v: bucketValue(b, view, mode) };
  }), [buckets, view, mode]);
  const top = Math.max(1, ...vals.map((x) => Math.max(x.d + x.o, x.v)));
  const below = mode === "net" ? Math.max(0, ...vals.map((x) => Math.max(x.cb, -x.v))) : 0;
  const PAD = 6; const H = 100;
  const y = (v: number) => PAD + ((top - v) / (top + below)) * (H - PAD * 2);
  const live = buckets.map((b, i) => (b.future ? -1 : i)).filter((i) => i >= 0);
  const points = live.map((i) => [i * 10 + 5, y(vals[i].v)] as const);
  const line = points.map(([px, py], i) => `${i ? "L" : "M"}${px} ${py.toFixed(2)}`).join(" ");
  const area = points.length > 1 ? `${line} L${points[points.length - 1][0]} ${y(0).toFixed(2)} L${points[0][0]} ${y(0).toFixed(2)} Z` : "";
  const last = points[points.length - 1];
  const selected = buckets.findIndex((b) => b.key === selectedKey);
  const shown = hover ?? (selected >= 0 ? selected : live[live.length - 1] ?? 0);
  const b = buckets[shown]; const x = vals[shown];
  const base = view === "hour" ? perHourText : usd;
  const fmt = full ? base : (v: number) => (Math.round(v) === 0 ? "—" : base(v));
  const labelStep = n > 12 ? 5 : 1;
  const columns = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };

  return (
    <div className={cn("money-chart", up ? "money-chart--up" : "money-chart--down")}>
      <p className="money-chart__readout" aria-live="polite">
        <span><strong>{b.label}</strong> · <strong>{fmt(x.v)}</strong>{b.partial && !b.future ? (view === "hour" ? " · last 30 days" : " so far") : ""}</span>
        <span className="money-chart__key money-chart__key--direct"><span>{referral ? "Pending payout" : "Your deals"} {fmt(x.d)}</span></span>
        {x.o > 0 && <span className="money-chart__key money-chart__key--override"><span>{referral ? "Paid out" : "Overrides"} {fmt(x.o)}</span></span>}
        {mode === "net" && <span className="money-chart__key money-chart__key--cb"><span>Chargebacks {x.cb > 0 ? `-${fmt(x.cb)}` : fmt(0)}</span></span>}
      </p>
      <div className="money-chart__frame">
        <svg className="money-chart__svg" viewBox={`0 0 ${n * 10} ${H}`} preserveAspectRatio="none" aria-hidden>
          {[0.25, 0.5, 0.75].map((f) => <line key={f} className="money-chart__grid" x1="0" x2={n * 10} y1={y(top * f)} y2={y(top * f)} />)}
          {vals.map((v, i) => {
            const dim = selected >= 0 && i !== selected && hover === null ? " money-chart__bar--dim" : "";
            return (
              <g key={buckets[i].key}>
                {v.d > 0 && <rect style={{ "--i": i } as CSSProperties} className={`money-chart__bar money-chart__bar--direct${dim}`} x={i * 10 + 1.6} width="6.8" y={y(v.d)} height={Math.max(y(0) - y(v.d), 0)} rx=".6" />}
                {v.o > 0 && <rect style={{ "--i": i } as CSSProperties} className={`money-chart__bar money-chart__bar--override${dim}`} x={i * 10 + 1.6} width="6.8" y={y(v.d + v.o)} height={Math.max(y(v.d) - y(v.d + v.o), 0)} rx=".6" />}
                {v.cb > 0 && <rect style={{ "--i": i } as CSSProperties} className={`money-chart__bar money-chart__bar--cb${dim}`} x={i * 10 + 1.6} width="6.8" y={y(0)} height={Math.max(y(-v.cb) - y(0), 0)} rx=".6" />}
              </g>
            );
          })}
          <line className="money-chart__zero" x1="0" x2={n * 10} y1={y(0)} y2={y(0)} />
          {area && <path className="money-chart__area" d={area} />}
          {line && <path className="money-chart__line" d={line} />}
        </svg>
        {last && <span className="money-chart__now" style={{ left: `${(last[0] / (n * 10)) * 100}%`, top: `${last[1]}%` }} aria-hidden />}
        <div className="money-chart__hits" style={columns}>
          {buckets.map((bucket, i) => (
            <button key={bucket.key} type="button" className="money-chart__hit" disabled={bucket.future}
              aria-pressed={i === selected} aria-label={`${bucket.label}: ${fmt(vals[i].v)}`}
              onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onFocus={() => setHover(i)} onBlur={() => setHover(null)}
              onClick={() => onSelect(bucket)} />
          ))}
        </div>
      </div>
      <div className="money-chart__axis" style={columns} aria-hidden>
        {buckets.map((bucket, i) => (
          <span key={bucket.key} data-on={i === selected} data-hide={(n - 1 - i) % labelStep !== 0}>{bucket.short}</span>
        ))}
      </div>
    </div>
  );
}

/** The month in progress as a running total: what is in (solid), where it is heading (dashed), last month (thin). */
export function MoneyPaceChart({ pace, full = true }: { pace: MoneyPace; full?: boolean }) {
  const [hover, setHover] = useState<number | null>(null);
  const pts = pace.points; const n = pts.length;
  const today = Math.max(pts.findIndex((p) => p.d === pace.asOf), 0);
  const all = pts.flatMap((p) => [p.actual, p.projected, p.before]).filter((v): v is number => v !== null);
  const top = Math.max(1, ...all); const floor = Math.min(0, ...all);
  const PAD = 6; const H = 100;
  const x = (i: number) => i * 10 + 5;
  const y = (v: number) => PAD + ((top - v) / (top - floor)) * (H - PAD * 2);
  const path = (pick: (p: MoneyPacePoint) => number | null) => {
    const steps: string[] = [];
    pts.forEach((p, i) => { const v = pick(p); if (v !== null) steps.push(`${steps.length ? "L" : "M"}${x(i)} ${y(v).toFixed(2)}`); });
    return steps.length > 1 ? steps.join(" ") : "";
  };
  const actual = path((p) => p.actual);
  const projected = path((p) => p.projected);
  const before = path((p) => p.before);
  const area = actual ? `${actual} L${x(today)} ${y(0).toFixed(2)} L${x(0)} ${y(0).toFixed(2)} Z` : "";
  const shown = hover ?? today;
  const p = pts[shown];
  const value = p.actual ?? p.projected ?? 0;
  const columns = { gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` };
  const left = (i: number) => `${(x(i) / (n * 10)) * 100}%`;
  const labelled = (day: number) => day === 1 || day === n || (day % 5 === 0 && n - day > 2);

  return (
    <div className="money-chart money-chart--up money-pace">
      <p className="money-chart__readout" aria-live="polite">
        <span><strong>{shown === today ? "Today" : longDay(p.d)}</strong> · <strong>{usd(value)}</strong>{shown === today ? " in so far" : p.actual !== null ? " in by then" : " at this pace"}</span>
        <span className="money-chart__key money-pace__key--pace"><span>On pace {usd(pace.month)} by {pace.monthShort} {n}</span></span>
        {p.before !== null && <span className="money-chart__key money-pace__key--before"><span>{pace.lastMonthShort} by day {p.day} {usd(p.before)}</span></span>}
      </p>
      <div className="money-chart__frame" role="img"
        aria-label={`${pace.monthLabel} running total: ${usd(pace.soFar)} in so far, on pace for ${usd(pace.month)}.${full ? ` ${pace.lastMonthLabel} finished at ${usd(pace.lastMonth)}.` : ""}`}>
        <svg className="money-chart__svg" viewBox={`0 0 ${n * 10} ${H}`} preserveAspectRatio="none" aria-hidden>
          {[0.25, 0.5, 0.75].map((f) => <line key={f} className="money-chart__grid" x1="0" x2={n * 10} y1={y(top * f)} y2={y(top * f)} />)}
          <line className="money-chart__zero" x1="0" x2={n * 10} y1={y(0)} y2={y(0)} />
          <line className="money-pace__today" x1={x(today)} x2={x(today)} y1={PAD} y2={H - PAD} />
          {before && <path className="money-pace__before" d={before} />}
          {area && <path className="money-pace__area" d={area} />}
          {projected && <path className="money-pace__projected" d={projected} />}
          {actual && <path className="money-pace__actual" d={actual} />}
        </svg>
        {today < n - 1 && <span className="money-pace__end" style={{ left: left(n - 1), top: `${y(pace.month)}%` }} aria-hidden />}
        <span className="money-chart__now" style={{ left: left(today), top: `${y(pace.soFar)}%` }} aria-hidden />
        <div className="money-pace__hits" style={columns} onPointerLeave={() => setHover(null)}>
          {pts.map((pt, i) => <span key={pt.d} data-on={i === hover} onPointerEnter={() => setHover(i)} onPointerDown={() => setHover(i)} />)}
        </div>
      </div>
      <div className="money-chart__axis" style={columns} aria-hidden>
        {pts.map((pt, i) => <span key={pt.d} data-on={i === today} data-hide={!labelled(pt.day) && i !== today}>{pt.day}</span>)}
      </div>
    </div>
  );
}

/** "How much money I'm on pace for", with its own graph (Sam, 2026-12-09). Always about today, whatever period is open above. */
export function MoneyPacePanel({ pace, mode, referral, advance, full = true }: { pace: MoneyPace; mode: MoneyMode; referral: boolean; advance?: MoneyPace | null; full?: boolean }) {
  if (Math.round(pace.month) === 0 && Math.round(pace.soFar) === 0 && Math.round(pace.lastMonth) === 0) return null;
  // An agent never sees "on pace for $0" or last month's line beside this one.
  if (!full && Math.round(pace.month) === 0) return null;
  return (
    <section className="money-panel money-panel--wide" aria-label="On pace for">
      <div className="money-panel__head">
        <h3 className="money-panel__title"><Target className="size-4" aria-hidden />On pace for</h3>
        <MoneyComparison current={pace.month} previous={pace.lastMonth} label={pace.lastMonthLabel} />
      </div>
      <p className="money-pace__number">
        <span className="money-pace__figure"><CountUp value={pace.month} format={usd} /></span>
        <span className="money-pace__unit">in {pace.monthLabel}{mode === "net" ? ", after chargebacks" : ""}</span>
      </p>
      {advance && !referral && <p className="money-advance" data-testid="money-pace-advance">{advanceText(advance.month)}</p>}
      <p className="money-panel__note">
        <b>{usd(pace.soFar)}</b> in so far, plus {plural(pace.workDaysLeft, "work day")} left at your last-30-day pace of <b>{usd(pace.perWorkDay)}</b> a work day.
        {!referral && (pace.parts.override > 0 || mode === "net") && <> Your deals <b>{usd(pace.parts.own)}</b> · <b className="is-green">Overrides {usd(pace.parts.override)}</b>{mode === "net" ? <> · <b className="is-red">Chargebacks -{usd(pace.parts.chargebacks)}</b></> : null}.</>}
      </p>
      <MoneyPaceChart pace={full ? pace : { ...pace, points: pace.points.map((pt) => ({ ...pt, before: null })) }} full={full} />
      <dl className="money-facts">
        <div><dt>This year</dt><dd>{usd(pace.year)}<small>{pace.yearLabel} · {usd(pace.yearSoFar)} in so far</small></dd></div>
        <div><dt>Next 12 months</dt><dd>{usd(pace.nextYear)}<small>if every month holds this pace</small></dd></div>
        {full && <div><dt>{pace.lastMonthLabel}</dt><dd>{usd(pace.lastMonth)}<small>{usd(pace.lastMonthToDate)} by the same day</small></dd></div>}
        <div><dt>Per work day</dt><dd>{usd(pace.perWorkDay)}<small>last 30 days · {plural(pace.rateDays, "work day")}</small></dd></div>
      </dl>
    </section>
  );
}

function Tile({ label, value, hint, tone, icon, format = usd, on, onClick, advance }: {
  label: string; value: number; hint: string; tone: "gold" | "green" | "red" | "cyan" | "plain"; icon: ReactNode;
  format?: (n: number) => string; on?: boolean; onClick?: () => void;
  /** What the same money pays up front: the small line under a full-year figure. */
  advance?: number | null;
}) {
  const body = (
    <>
      <p className="money-tile__label">{icon}{label}</p>
      <p className="money-tile__value"><CountUp value={value} format={format} /></p>
      {advance !== undefined && advance !== null && <p className="money-advance">{advanceText(advance)}</p>}
      <p className="money-tile__hint">{hint}</p>
    </>
  );
  const className = cn("money-tile", tone !== "plain" && `money-tile--${tone}`, on && "money-tile--on");
  return onClick
    ? <button type="button" className={className} aria-pressed={Boolean(on)} onClick={onClick}>{body}</button>
    : <div className={className}>{body}</div>;
}

function Panel({ title, icon, total, totalTone, wide, children, label }: {
  title: string; icon: ReactNode; total?: string; totalTone?: "gold" | "red"; wide?: boolean; children: ReactNode; label?: string;
}) {
  return (
    <section className={cn("money-panel", wide && "money-panel--wide")} aria-label={label ?? title}>
      <div className="money-panel__head">
        <h3 className="money-panel__title">{icon}{title}</h3>
        {total && <span className={cn("money-panel__total", totalTone && `money-panel__total--${totalTone}`)}>{total}</span>}
      </div>
      {children}
    </section>
  );
}

/** Presentation only: Finances feeds it live data, tests and visual QA feed it fixtures. */
export function MoneyBoardView({ data, extras, onViewPolicies, full: fullProp }: {
  data: MoneyBoardData; extras?: MoneyExtras | null; onViewPolicies?: () => void;
  /** Admin or owner: every figure. Without it (every agent) the board shows gains and the action that fixes a problem. */
  full?: boolean;
}) {
  const [view, setView] = useState<MoneyView>("month");
  const [mode, setMode] = useState<MoneyMode>("gross");
  const [anchorDay, setAnchorDay] = useState<string | null>(null);
  const [moreRecent, setMoreRecent] = useState(false);
  const { asOf, agent, people, firstDay } = data;
  // Every figure on the page is the full first year; data.rows (what is paid up front, then later months) is the
  // small advance line under the main ones.
  const paid = data.rows;
  const rows = useMemo(() => fullYearRows(paid), [paid]);
  const anchor = anchorDay && anchorDay <= asOf ? anchorDay : asOf;
  const referral = agent.referralLane;
  // The owner is the only reader with the advance length, so the owner is always full.
  const full = fullProp ?? agent.advanceMonths !== null;
  // Agents read what they earned: no "after chargebacks" view (red bars below the line, "Chargebacks -$X").
  const activeMode: MoneyMode = referral || !full ? "gross" : mode;
  // "$0" never reaches an agent; an empty figure reads as a dash until the first deal fills it.
  const money = full ? usd : (n: number) => (Math.round(n) === 0 ? "—" : usd(n));
  const perHour = full ? perHourText : (n: number) => (Math.round(n) === 0 ? "—" : perHourText(n));
  // The small advance line only appears for an agent once there is an advance to show.
  const advLine = (n: number) => (!full && Math.round(n) === 0 ? null : n);

  const m = useMemo(() => {
    const period = periodFor(view, anchor, asOf);
    const prior = priorPeriod(view, period);
    const totals = totalsBetween(rows, period.start, period.end);
    const before = totalsBetween(rows, prior.start, prior.end);
    const value = amountOf(totals, activeMode);
    const rate = rateFor(rows, view, period, asOf, firstDay, activeMode);
    // The hour view compares with the whole month before, never with a slice of it.
    const rateBefore = rateFor(rows, "hour", periodFor("month", prior.start, asOf), asOf, firstDay, activeMode);
    const hero = view === "hour" ? rate.value : value;
    const heroBefore = view === "hour" ? rateBefore.value : amountOf(before, activeMode);
    const buckets = seriesFor(rows, view, anchor, asOf, firstDay);
    const live = buckets.filter((b) => !b.future);
    const best = live.reduce<MoneyBucket | null>((top, b) => (!top || bucketValue(b, view, activeMode) > bucketValue(top, view, activeMode) ? b : top), null);
    const advTotals = totalsBetween(paid, period.start, period.end);
    const advHero = view === "hour" ? rateFor(paid, view, period, asOf, firstDay, activeMode).value : amountOf(advTotals, activeMode);
    const advReports = new Map(overridesByReport(paid, period.start, period.end, people).map((r) => [r.id, r]));
    const fullReports = overridesByReport(rows, period.start, period.end, people);
    // A report with nothing new in the period but later months landing: no first-year money here (it counted in
    // the month the deal posted), so the line shows only its advance.
    const laterOnly = [...advReports.values()].filter((a) => !fullReports.some((r) => r.id === a.id))
      .map((a) => ({ ...a, amount: 0, ap: 0, deals: 0, lost: 0 }));
    return {
      period, prior, totals, before, value, hero, heroBefore, buckets, best, rate, advTotals, advHero, advReports,
      average: averageFor(buckets, view, activeMode, firstDay),
      reports: [...fullReports, ...laterOnly],
      sellers: overridesBySeller(rows, period.start, period.end, people),
    };
  }, [rows, paid, people, view, anchor, asOf, activeMode, firstDay]);

  const pace = useMemo(() => paceSeries(rows, asOf, firstDay, activeMode), [rows, asOf, firstDay, activeMode]);
  const advPace = useMemo(() => paceSeries(paid, asOf, firstDay, activeMode), [paid, asOf, firstDay, activeMode]);
  // Present only on the owner's screens. Every line that names the advance is behind it.
  const adv = agent.advanceMonths;
  // Owner panels below the top board may name the length; the top board and every agent screen never do.
  const advPanel = (n: number) => advanceText(n, adv);
  const movement = netMovement(m.totals, m.before);
  const difference = Math.round(m.hero * 100) - Math.round(m.heroBefore * 100);
  // Agents never get the red down-trend styling.
  const up = !full || difference >= 0;
  const signed = (amount: number) => (amount > 0 ? "+" : "") + usdCents(amount);
  const name = agent.name ?? NO_NAME;
  const spreadOnNew = Math.max(agent.pctUsed - 60, 0);
  const selectedKey = view === "day" ? anchor : view === "year" ? null : monthStart(anchor);
  const comparisonLabel = `${m.prior.label}${m.period.partial && view !== "hour" ? " to date" : ""}`;
  const heroLabel = referral
    ? `Referral money · ${m.period.label}`
    : view === "hour"
      ? `${activeMode === "net" ? "After chargebacks, you make per hour" : "You make per hour"} · ${m.rate.label}`
      : `${activeMode === "net" ? "After chargebacks" : "You made"} · ${m.period.label}${m.period.partial ? " so far" : ""}`;
  const left = Math.max(m.totals.wouldPay - m.totals.referral - m.totals.referralPending, 0);
  const recent = moreRecent ? data.recent : data.recent.slice(0, 8);
  const save = extras ? extras.deals.pending + extras.deals.at_risk + extras.at_risk.lapse_pending : 0;
  const topReport = m.reports[0]?.amount ?? 0;

  const pick = (bucket: MoneyBucket) => {
    setAnchorDay(view === "day" ? bucket.start : bucket.end);
    if (view === "year") setView("month");
  };

  return (
    <>
      <section aria-label={data.viewingOther ? `${name}'s money` : "Your money"}
        className={cn("money-board", !up && "money-board--down", activeMode === "net" && "money-board--net")}>
        <div className="money-board__top">
          <div>
            <p className="money-board__eyebrow"><Flame className="size-4" aria-hidden />{data.viewingOther ? `${name}'s money` : "Your money"}</p>
            <p className="money-board__who"><strong>{name}</strong></p>
          </div>
          {referral
            ? <span className="money-chip money-chip--gold">Referral lane · $100 a deal</span>
            : full
              ? <span className="money-chip money-chip--gold">{agent.pctUsed}% contract{agent.ethosLevel ? ` · Ethos ${agent.ethosLevel}` : ""}</span>
              : agent.ethosLevel ? <span className="money-chip money-chip--gold">Ethos {agent.ethosLevel}</span> : null}
        </div>

        <div className="money-board__controls">
          <div className="money-seg" role="group" aria-label="Show money by">
            {VIEWS.filter((v) => !referral || v.id !== "hour").map((v) => (
              <button key={v.id} type="button" aria-pressed={view === v.id}
                onClick={() => setView(v.id)}>{v.label}</button>
            ))}
          </div>
          <div className="money-board__period">
            <button type="button" className="money-step" aria-label="Earlier" disabled={!canShift(view, anchor, -1, asOf, firstDay)}
              onClick={() => setAnchorDay(shiftAnchor(view, anchor, -1, asOf, firstDay))}><ChevronLeft className="size-5" aria-hidden /></button>
            <span className="money-board__period-label" aria-live="polite">{m.period.label}</span>
            <button type="button" className="money-step" aria-label="Later" disabled={!canShift(view, anchor, 1, asOf, firstDay)}
              onClick={() => setAnchorDay(shiftAnchor(view, anchor, 1, asOf, firstDay))}><ChevronRight className="size-5" aria-hidden /></button>
          </div>
        </div>

        <div className="money-board__hero">
          <p className="money-board__label">{heroLabel}</p>
          <p className="money-board__number" key={`${view}:${activeMode}:${m.period.start}`}>
            <span className="money-board__figure"><CountUp value={m.hero} format={money} /></span>
            {view === "hour" && <span className="money-board__unit">/ hour</span>}
            <MoneyComparison hero current={m.hero} previous={m.heroBefore} label={comparisonLabel} hourly={view === "hour"} />
          </p>
          {!referral && advLine(m.advHero) !== null && <p className="money-advance money-advance--hero" data-testid="money-hero-advance">{advanceText(m.advHero)}{view === "hour" ? " / hour" : ""}</p>}
          <p className="money-board__sub">
            {referral ? (
              <>{plural(Math.round((m.totals.referral + m.totals.referralPending) / 100), "deal")} at <b>$100</b> each · <b className="is-green">{usd(m.totals.referral)} paid out</b> · <b className="is-gold">{usd(m.totals.referralPending)} pending payout</b></>
            ) : view === "hour" ? (
              <><b>{money(m.rate.amount)}</b> {m.rate.phrase}, over {plural(m.rate.hours, "full-time hour")} ({WORK_HOURS_PER_DAY}-hour days, Monday to Friday)</>
            ) : (
              <>Your deals <b>{money(m.totals.direct)}</b> · <b className="is-green">Overrides {money(m.totals.override)}</b>{activeMode === "net" ? <> · <b className="is-red">Chargebacks -{usd(m.totals.chargebacks)}</b></> : null}</>
            )}
          </p>
        </div>

        {/* Sam 2026-12-18: no signed "earnings down / chargebacks up" deltas on the agent's board.
            When earnings grew, say so; when a policy needs attention, give the one action that fixes it. */}
        {activeMode === "net" && view !== "hour" && (movement.net > 0 || (onViewPolicies && m.totals.chargebacks > 0)) && (
          <section aria-label="Your money this period" className="mt-4 rounded-xl border border-current/15 bg-black/5 p-4">
            {movement.net > 0 && <p className="text-sm font-bold tabular-nums">Net earnings up {signed(movement.net)} vs {comparisonLabel}</p>}
            {onViewPolicies && m.totals.chargebacks > 0 && <>
              <p className="mt-1 text-sm">Some policies need a payment check. Saving them protects your earnings.</p>
              <button type="button" className="money-link money-link--solid mt-3" onClick={onViewPolicies}>Review policies</button>
            </>}
          </section>
        )}

        {!referral && full && (
          <div className="money-board__controls">
            <div className="money-seg money-seg--net" role="group" aria-label="Chart shows">
              <button type="button" aria-pressed={mode === "gross"} onClick={() => setMode("gross")}>Earned</button>
              <button type="button" aria-pressed={mode === "net"} onClick={() => setMode("net")}>After chargebacks</button>
            </div>
          </div>
        )}

        <MoneyTrendChart buckets={m.buckets} view={view} mode={activeMode} selectedKey={selectedKey} up={up} onSelect={pick} referral={referral} full={full} />

        <div className="money-split">
          {referral ? (
            <>
              <Tile label="Referral earned" tone="green" icon={<Wallet className="size-3.5" aria-hidden />} value={m.totals.referral}
                hint={`${plural(Math.round(m.totals.referral / 100), "deal")} paid out × $100`} />
              <Tile label="Pending payout" tone="gold" icon={<Clock className="size-3.5" aria-hidden />} value={m.totals.referralPending}
                hint="Pays $100 when the policy is issued and paid" />
              <Tile label="Licensed would have paid" tone="cyan" icon={<TrendingUp className="size-3.5" aria-hidden />} value={m.totals.wouldPay}
                advance={m.advTotals.wouldPay} hint="What a licensed agent with an Ethos contract makes in the first year on the same deals" />
              {full && <Tile label="Left on the table" tone="red" icon={<AlertTriangle className="size-3.5" aria-hidden />} value={left}
                hint={agent.licensed ? "Get your Ethos contract to keep the full commission" : "Get licensed to keep the full commission"} />}
            </>
          ) : (
            <>
              <Tile label="Direct commission" tone="gold" icon={<Wallet className="size-3.5" aria-hidden />} value={m.totals.direct} advance={advLine(m.advTotals.direct)} format={money}
                // No formula here, even for the owner: this board is the part that gets screenshotted and posted.
                hint={!full && m.totals.deals === 0 ? "Your next deal lands here" : `${plural(m.totals.deals, "deal")} · ${usd(m.totals.ownAp)} premium${m.advTotals.directLater > 0 ? ` · advance includes ${usd(m.advTotals.directLater)} from earlier deals` : ""}`} />
              <Tile label="Overrides" tone="green" icon={<Users className="size-3.5" aria-hidden />} value={m.totals.override} advance={advLine(m.advTotals.override)} format={money}
                hint={m.totals.override > 0 ? `${usd(m.totals.teamAp)} team premium through ${plural(m.reports.length, "direct report")}${m.advTotals.overrideLater > 0 ? ` · advance includes ${usd(m.advTotals.overrideLater)} from earlier deals` : ""}` : agent.downline > 0 ? (full ? "No team production in this period" : "Your team's deals pay you here") : "No team yet. Recruit to switch this on"} />
              {full && <>
                <Tile label="Chargebacks" tone="red" icon={<ShieldAlert className="size-3.5" aria-hidden />} value={-m.totals.chargebacks} advance={m.advTotals.chargebacks > 0 ? -m.advTotals.chargebacks : null}
                  format={(v) => (Math.round(v) === 0 ? "$0" : usd(v))} hint={m.totals.chargebacks > 0 ? "Policies shown lost in this period" : "Nothing lost in this period"} />
                <Tile label="After chargebacks" tone="plain" icon={<ShieldCheck className="size-3.5" aria-hidden />} value={m.totals.net} advance={m.advTotals.net}
                  on={mode === "net"} onClick={() => setMode(mode === "net" ? "gross" : "net")}
                  hint={mode === "net" ? "Showing after chargebacks. Tap for earned" : "Tap to see the chart after chargebacks"} />
              </>}
            </>
          )}
        </div>

        <dl className="money-facts">
          <div>
            <dt>{m.average.label}</dt>
            <dd>{view === "hour" ? perHour(m.average.value) : money(m.average.value)}<small>{m.average.basis}</small></dd>
          </div>
          <div>
            <dt>Best {view === "day" ? "day" : "month"}</dt>
            <dd>{m.best ? (view === "hour" ? perHour(bucketValue(m.best, view, activeMode)) : money(bucketValue(m.best, view, activeMode))) : "—"}<small>{m.best?.label ?? (full ? "No money yet" : "Your first deal sets it")}</small></dd>
          </div>
          <div>
            {referral
              ? <><dt>Per deal</dt><dd>{usd(100)}<small>once the policy is issued and paid</small></dd></>
              : view === "hour"
              ? <><dt>Per work day</dt><dd>{money(m.rate.amount / m.rate.days)}<small>{m.rate.label} · {plural(m.rate.days, "work day")}</small></dd></>
              : <><dt>Per hour</dt><dd>{perHour(m.rate.value)}<small>{m.rate.label} · 40-hour week</small></dd></>}
          </div>
          <div>
            <dt>Deals</dt>
            <dd>{!full && m.totals.deals === 0 ? "—" : m.totals.deals.toLocaleString()}<small>{!full && m.totals.deals === 0 ? "Your next deal counts here" : `${usdCompact(m.totals.ownAp)} premium written`}</small></dd>
          </div>
        </dl>

        <p className="money-board__foot">
          <span className="money-board__brand">{APEX_BRAND.legalName}</span>
          <span>Estimated from posted production. Not a carrier statement.</span>
        </p>
      </section>

      <div className="money-grid">
        <MoneyPacePanel pace={pace} mode={activeMode} referral={referral} advance={advPace} full={full} />
        {referral ? (
          <>
            <Panel title="Your referral deals" icon={<Wallet className="size-4 is-green" aria-hidden />} total={full || Math.round(m.totals.referral + m.totals.referralPending) > 0 ? usd(m.totals.referral + m.totals.referralPending) : undefined}>
              <p className="money-panel__note">Every deal you bring in pays <b>$100</b> once the policy is issued and paid. {m.period.label}: <b className="is-green">{usd(m.totals.referral)} paid out</b>, <b className="is-gold">{usd(m.totals.referralPending)} pending</b>.</p>
              {data.recent.filter((r) => r.kind === "direct" && (full || r.state !== "lost")).length === 0
                ? <p className="money-panel__empty">Your first deal puts <b>$100</b> here.</p>
                : <ul className="money-rows">{recent.filter((r) => r.kind === "direct" && (full || r.state !== "lost")).map((r, i) => (
                    <li key={`${r.d}:${i}`} className="money-row">
                      <span className="money-row__name">{shortClient(r.client)}</span>
                      <span className="money-row__meta">{shortDay(r.d)}{r.carrier ? ` · ${r.carrier}` : ""} · {usd(r.ap)} premium</span>
                      <span className={cn("money-row__amount", r.state === "lost" ? "is-red" : r.state === "paid" ? "is-green" : "is-gold")}>
                        {r.state === "lost" ? "$0" : "$100"}
                        <small><span className={`money-state money-state--${r.state}`}>{r.state === "paid" ? "Referral bonus paid" : r.state === "lost" ? "Lost" : "Pending payout"}</span></small>
                      </span>
                    </li>
                  ))}</ul>}
              {data.recent.length > 8 && !moreRecent && <button type="button" className="money-link money-more" onClick={() => setMoreRecent(true)}>Show more</button>}
            </Panel>
            <Panel title={agent.licensed ? "Get your Ethos contract" : "Get licensed"} icon={<GraduationCap className="size-4 is-gold" aria-hidden />}
              total={full ? usd(left) : usd(m.totals.wouldPay)} totalTone={full ? "red" : "gold"}>
              <p className="money-panel__note">
                The same deals pay <b>{usd(m.totals.wouldPay)}</b> in the first year to a licensed agent with an Ethos contract ({advanceText(m.advTotals.wouldPay).toLowerCase()}).
                {full ? <> That is <b>{usd(left)}</b> left on the table in {m.period.label}.</> : <> {agent.licensed ? "Your Ethos contract" : "Your license"} puts that in your pocket.</>}
              </p>
              <p className="money-more">
                <Link to={agent.licensed ? CONTRACTING_PROFILE_PATH : "/get-licensed"} className="money-link money-link--solid">
                  <GraduationCap className="size-4" aria-hidden />{agent.licensed ? "Get your Ethos contract" : "Finish your license"}
                </Link>
              </p>
            </Panel>
          </>
        ) : (
          <>
            <Panel title="Overrides: how your team pays you" icon={<Users className="size-4 is-green" aria-hidden />} total={full || Math.round(m.totals.override) > 0 ? usd(m.totals.override) : undefined} label="Overrides">
              {m.advTotals.override > 0 && <p className="money-advance">{advPanel(m.advTotals.override)}</p>}
              {m.reports.length > 0 ? (
                <>
                  <p className="money-panel__note">
                    {adv !== null
                      ? <>You keep the gap between your <b>{agent.pctUsed}%</b> and each direct report's Ethos rate on everything their team writes. Full first year shown; <b>{adv} of 12 months</b> are paid when a deal posts, the rest month by month while the policy is in force. {m.period.label}.</>
                      : full
                        ? <>You keep the gap between your <b>{agent.pctUsed}%</b> and each direct report's rate on everything their team writes. Full first year shown, with the advance under it. {m.period.label}.</>
                        : <>You keep the gap between your contract and each direct report's rate on everything their team writes. Full first year shown, with the advance under it. {m.period.label}.</>}
                  </p>
                  <ul className="money-rows">
                    {m.reports.map((r) => (
                      <li key={r.id} className="money-row">
                        <span className="money-row__name">{r.name}</span>
                        <span className="money-row__meta">
                          {/* Nothing new posted in the period: the line is later months of earlier deals, not "$0 premium". */}
                          {r.deals === 0 && r.later > 0 ? "Earlier deals still in force" : `${usd(r.ap)} premium · ${plural(r.deals, "deal")}`} · {adv !== null
                            ? `${r.partner ? `you keep ${r.spread}%` : `${agent.pctUsed}% − ${agent.pctUsed - r.spread}% = ${r.spread}%`}${r.deals > 0 && (m.advReports.get(r.id)?.later ?? 0) > 0 ? ` · advance has +${usd(m.advReports.get(r.id)?.later ?? 0)} later months` : ""}`
                            : full ? `you keep ${r.spread}%` : "your override"}{full && r.lost > 0 ? ` · -${usd(r.lost)} charged back` : ""}
                        </span>
                        <span className="money-row__amount is-green">{r.deals === 0 && r.later > 0 ? "—" : usd(r.amount)}<small>{advPanel(m.advReports.get(r.id)?.amount ?? 0)}</small></span>
                        <span className="money-row__bar" aria-hidden><i style={{ width: `${topReport > 0 ? Math.max((r.amount / topReport) * 100, 2) : 0}%` }} /></span>
                      </li>
                    ))}
                  </ul>
                  {m.sellers.length > 1 && m.sellers.some((s) => !m.reports.some((r) => r.id === s.id)) && (
                    <>
                      <p className="money-panel__note"><b>Top sellers behind it</b></p>
                      <ul className="money-rows">
                        {m.sellers.slice(0, 5).map((s) => (
                          <li key={s.id} className="money-row">
                            <span className="money-row__name">{s.name}</span>
                            <span className="money-row__meta">{usd(s.ap)} premium · {plural(s.deals, "deal")}</span>
                            <span className="money-row__amount">{usd(s.amount)}</span>
                          </li>
                        ))}
                      </ul>
                    </>
                  )}
                </>
              ) : agent.downline > 0 ? (
                full
                  ? <p className="money-panel__empty">Your team wrote nothing that pays you in {m.period.label}. When they post, you keep the gap between your <b>{agent.pctUsed}%</b> and their rate.</p>
                  : <p className="money-panel__empty">When your team posts, you keep the gap between your contract and their rate on every deal.</p>
              ) : spreadOnNew > 0 ? (
                full
                  ? <p className="money-panel__empty">No team yet. Every agent you bring in at 60% pays you <b>{spreadOnNew}%</b> of what they write. One agent writing $10,000 a month is <b>{usd(100 * spreadOnNew)}</b> a month to you without selling a policy.</p>
                  : <p className="money-panel__empty">Every agent you bring in pays you an override on what they write. One agent writing $10,000 a month is <b>{usd(100 * spreadOnNew)}</b> a month to you without selling a policy.</p>
              ) : (
                <p className="money-panel__empty">{full ? "Overrides start when your contract is above a new agent's 60%." : "Overrides start when your contract level is above a new agent's."} Raise your level, then every recruit's production pays you the gap.</p>
              )}
            </Panel>

            <Panel title="How you get paid" icon={<Zap className="size-4 is-gold" aria-hidden />}>
              <dl className="money-formula">
                <div>
                  <dt>Your contract</dt>
                  <dd>
                    {full ? <span className="is-gold">{agent.pctUsed}%</span> : agent.ethosLevel ? null : "Your Ethos contract"}{agent.ethosLevel ? `${full ? " · " : ""}Ethos ${agent.ethosLevel}` : ""}
                    {full && agent.pct === null && <span className="is-dim"> · no rate on file yet, shown at the 60% starting rate</span>}
                    {agent.sheetLevel && agent.ethosLevel && agent.sheetLevel !== agent.ethosLevel && <span className="is-dim"> · the Ethos sheet shows {agent.sheetLevel}</span>}
                  </dd>
                </div>
                {adv !== null ? (
                  <>
                    <div><dt>Shown</dt><dd>Big figures are the full first year (annual premium × {agent.pctUsed}%). The small <span className="is-gold">Advance</span> line is what is paid up front plus later months as they land.</dd></div>
                    <div><dt>Advance</dt><dd><span className="is-gold">{adv} of 12 months</span> paid when a deal posts.<span className="is-dim"> · owner view, agents are never shown this</span></dd></div>
                    <div><dt>Your own deals</dt><dd>Annual premium × {agent.pctUsed}% for the first year; × {adv}/12 when the deal posts. A $1,200 policy is <span className="is-gold">{usd(agent.pctUsed * 12)}</span> a year, <span className="is-gold">{usd(agent.pctUsed * adv)}</span> up front.</dd></div>
                    <div><dt>Overrides</dt><dd>Team premium × (your {agent.pctUsed}% minus your direct report's Ethos rate) × {adv}/12 up front. <span className="is-green">Paid on their whole team.</span></dd></div>
                    {adv < 12 && <div><dt>Later months</dt><dd>{adv === 11 ? "Month 12 lands" : `Months ${adv + 1} to 12 land`} one at a time, only on policies a carrier record or the deal shows in force.</dd></div>}
                    {data.unbacked && (
                      <div data-testid="money-unbacked">
                        <dt>Not counted</dt>
                        <dd>
                          Later months on {data.unbacked.policies.toLocaleString("en-US")} older {data.unbacked.policies === 1 ? "policy" : "policies"} with no carrier status on file.
                          If every one is still in force that is <span className="is-green">{usd(data.unbacked.month)}</span> more this month and <span className="is-green">{usd(data.unbacked.year)}</span> this year.
                          {data.unbacked.seenKnown >= 20 && (
                            <> Of older policies that do have a status, {Math.round((data.unbacked.seenInForce / data.unbacked.seenKnown) * 100)}% are still in force, which makes it closer to {usd(data.unbacked.month * data.unbacked.seenInForce / data.unbacked.seenKnown)} and {usd(data.unbacked.year * data.unbacked.seenInForce / data.unbacked.seenKnown)}.</>
                          )}
                        </dd>
                      </div>
                    )}
                    <div><dt>Chargebacks</dt><dd>A policy shown lapsed or cancelled takes back the up-front money, in the period the loss was recorded.</dd></div>
                  </>
                ) : (
                  <>
                    <div><dt>Shown</dt><dd>Big figures are the full first year of your deals. The smaller <span className="is-gold">Advance</span> line is what is paid when deals post.</dd></div>
                    <div><dt>Your own deals</dt><dd>Each deal pays you an advance when it posts, then month by month while the policy stays in force{full ? <>, at your <span className="is-gold">{agent.pctUsed}%</span> contract</> : null}.</dd></div>
                    <div><dt>Overrides</dt><dd>The gap between your {full ? `${agent.pctUsed}%` : "contract"} and your direct report's rate, paid the same way. <span className="is-green">Paid on their whole team.</span></dd></div>
                    <div><dt>Keep it in force</dt><dd>Every month a policy stays in force keeps paying you. Help a client fix a payment and the money stays yours.</dd></div>
                  </>
                )}
              </dl>
            </Panel>

            <Panel title="Latest money" icon={<Flame className="size-4 is-gold" aria-hidden />} wide>
              {data.recent.filter((r) => full || r.state !== "lost").length === 0
                ? <p className="money-panel__empty">Your first posted deal lands here with its first year and its advance.</p>
                : <ul className="money-rows">{recent.filter((r) => full || r.state !== "lost").map((r, i) => (
                    <li key={`${r.d}:${r.kind}:${i}`} className="money-row">
                      <span className="money-row__name">{r.kind === "override" ? `Override · ${people[r.seller ?? ""] ?? NO_NAME}` : shortClient(r.client)}</span>
                      <span className="money-row__meta">{shortDay(r.d)}{r.carrier ? ` · ${r.carrier}` : ""} · {usd(r.ap)} premium{adv !== null ? ` × ${r.rate}%` : ""}</span>
                      <span className={cn("money-row__amount", r.state === "lost" ? "is-red" : r.kind === "override" ? "is-green" : "is-gold")}>
                        {r.state === "lost" ? `-${usd(fullYearOf(r))}` : `+${usd(fullYearOf(r))}`}
                        <small>{advPanel(r.state === "lost" ? -r.amount : r.amount)}</small>
                        <small><span className={`money-state money-state--${r.state}`}>{r.state === "paid" ? "Commission paid" : r.state === "lost" ? "Charged back" : "Pending"}</span></small>
                      </span>
                    </li>
                  ))}</ul>}
              {data.recent.length > 8 && !moreRecent && <button type="button" className="money-link money-more" onClick={() => setMoreRecent(true)}>Show more</button>}
            </Panel>
          </>
        )}

        {extras && !data.viewingOther && (
          <Panel title={full ? "Protect your money" : "Keep your policies paying"} icon={<ShieldCheck className={cn("size-4", full ? "is-red" : "is-green")} aria-hidden />} wide>
            <div className="money-split">
              {full && <Tile label="Chargeback balance" tone={extras.chargebacks.outstanding > 0 ? "red" : "green"} icon={<ShieldAlert className="size-3.5" aria-hidden />}
                value={extras.chargebacks.outstanding}
                hint={extras.chargebacks.outstanding > 0
                  ? `${plural(extras.chargebacks.outstanding_count, "chargeback")} outstanding with the carrier`
                  : extras.chargebacks.covered > 0 ? `Clear. ${usd(extras.chargebacks.covered)} covered so far` : "Clear. Keep it that way"} />}
              {full ? (
                <Tile label={save > 0 ? "Deals to save now" : "Policies in force"} tone={save > 0 ? "gold" : "green"} icon={<AlertTriangle className="size-3.5" aria-hidden />}
                  value={save > 0 ? extras.deals.pending_ap + extras.at_risk.exposure : extras.deals.active}
                  format={save > 0 ? usd : (v) => Math.round(v).toLocaleString()}
                  hint={save > 0 ? `${extras.deals.pending} pending · ${extras.deals.at_risk} at risk · ${extras.at_risk.lapse_pending} about to lapse` : "Nothing at risk right now"}
                  onClick={onViewPolicies} />
              ) : save > 0 ? (
                <Tile label="Policies to save" tone="gold" icon={<ShieldCheck className="size-3.5" aria-hidden />}
                  value={save} format={(v) => Math.round(v).toLocaleString()}
                  hint="A quick call keeps these paying you. Tap to review policies" onClick={onViewPolicies} />
              ) : extras.deals.active > 0 ? (
                <Tile label="Policies in force" tone="green" icon={<ShieldCheck className="size-3.5" aria-hidden />}
                  value={extras.deals.active} format={(v) => Math.round(v).toLocaleString()}
                  hint="Paying you every month they stay in force" onClick={onViewPolicies} />
              ) : null}
            </div>
          </Panel>
        )}
      </div>
    </>
  );
}

/** The live board: loads the lines for the signed-in agent, or for one agent an admin or upline may read. */
export function MoneyBoard({ onViewPolicies, agentId }: { onViewPolicies?: () => void; agentId?: string | null }) {
  const board = useMoneyBoard(agentId);
  // Admins keep every figure; Finances never mounts this board while an admin previews an agent.
  const { isAdmin } = useAuth();
  const extras = useQuery({
    queryKey: ["galaxy-money-extras"], enabled: !agentId, staleTime: 60_000, retry: 1,
    queryFn: () => moneyRpc<MoneyExtras>("galaxy_my_money_extras"),
  });
  if (board.isPending) return <div className="money-skeleton" role="status" aria-label="Loading your money" />;
  if (board.isError) {
    return (
      <p role="alert" className="money-alert money-panel">
        <AlertTriangle className="size-4" aria-hidden />
        <span>Your money summary did not load. The tabs below still work. <button type="button" className="money-link" onClick={() => board.refetch()}>Try again</button></span>
      </p>
    );
  }
  if (!board.data) return null;
  return <MoneyBoardView data={board.data} extras={extras.data?.ok ? extras.data : null} onViewPolicies={onViewPolicies} full={isAdmin || board.data.agent.advanceMonths !== null} />;
}
