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
 */
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { AlertTriangle, ChevronLeft, ChevronRight, Clock, Flame, GraduationCap, ShieldAlert, ShieldCheck, TrendingDown, TrendingUp, Users, Wallet, Zap } from "lucide-react";
import { CountUp } from "@/components/ui/delight/CountUp";
import { APEX_BRAND } from "@/config/brand";
import { CONTRACTING_PROFILE_PATH } from "@/lib/contractingLinks";
import { moneyRpc, useMoneyBoard } from "@/hooks/useMoneyBoard";
import { cn } from "@/lib/utils";
import {
  WORK_HOURS_PER_DAY, amountOf, averageFor, bucketValue, canShift, changeText, monthStart, overridesByReport, overridesBySeller,
  paceFor, periodFor, priorPeriod, rateFor, seriesFor, shiftAnchor, shortClient, shortDay, totalsBetween, usd, usdCompact,
  type MoneyBoardData, type MoneyBucket, type MoneyMode, type MoneyView, NO_NAME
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
export function MoneyTrendChart({ buckets, view, mode, selectedKey, up, onSelect, referral = false }: {
  buckets: MoneyBucket[]; view: MoneyView; mode: MoneyMode; selectedKey: string | null; up: boolean;
  onSelect: (bucket: MoneyBucket) => void; referral?: boolean;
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
  const fmt = view === "hour" ? perHourText : usd;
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

function Tile({ label, value, hint, tone, icon, format = usd, on, onClick }: {
  label: string; value: number; hint: string; tone: "gold" | "green" | "red" | "cyan" | "plain"; icon: ReactNode;
  format?: (n: number) => string; on?: boolean; onClick?: () => void;
}) {
  const body = (
    <>
      <p className="money-tile__label">{icon}{label}</p>
      <p className="money-tile__value"><CountUp value={value} format={format} /></p>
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
export function MoneyBoardView({ data, extras, onViewPolicies }: {
  data: MoneyBoardData; extras?: MoneyExtras | null; onViewPolicies?: () => void;
}) {
  const [view, setView] = useState<MoneyView>("month");
  const [mode, setMode] = useState<MoneyMode>("gross");
  const [anchorDay, setAnchorDay] = useState<string | null>(null);
  const [moreRecent, setMoreRecent] = useState(false);
  const { asOf, agent, rows, people, firstDay } = data;
  const anchor = anchorDay && anchorDay <= asOf ? anchorDay : asOf;
  const referral = agent.referralLane;
  const activeMode: MoneyMode = referral ? "gross" : mode;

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
    return {
      period, prior, totals, before, value, hero, heroBefore, buckets, best, rate,
      delta: changeText(hero, heroBefore, view === "hour" ? "/hr" : ""),
      average: averageFor(buckets, view, activeMode, firstDay),
      pace: paceFor(rows, view, period, firstDay, activeMode),
      reports: overridesByReport(rows, period.start, period.end, people),
      sellers: overridesBySeller(rows, period.start, period.end, people),
    };
  }, [rows, people, view, anchor, asOf, activeMode, firstDay]);

  const up = m.hero >= m.heroBefore;
  const name = agent.name ?? NO_NAME;
  const spreadOnNew = Math.max(agent.pctUsed - 60, 0);
  const selectedKey = view === "day" ? anchor : view === "year" ? null : monthStart(anchor);
  const compare = `vs ${m.prior.label}${m.period.partial && view !== "hour" ? " to date" : ""}`;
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
            : <span className="money-chip money-chip--gold">{agent.pctUsed}% contract{agent.ethosLevel ? ` · Ethos ${agent.ethosLevel}` : ""}</span>}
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
            <span className="money-board__figure"><CountUp value={m.hero} format={usd} /></span>
            {view === "hour" && <span className="money-board__unit">/ hour</span>}
            <span className={cn("money-chip money-board__delta", up ? "money-chip--up" : "money-chip--down")}>
              {up ? <TrendingUp className="size-4" aria-hidden /> : <TrendingDown className="size-4" aria-hidden />}
              {m.delta ? `${m.delta} ${compare}` : `Nothing yet ${compare}`}
            </span>
          </p>
          <p className="money-board__sub">
            {referral ? (
              <>{plural(Math.round((m.totals.referral + m.totals.referralPending) / 100), "deal")} at <b>$100</b> each · <b className="is-green">{usd(m.totals.referral)} paid out</b> · <b className="is-gold">{usd(m.totals.referralPending)} pending payout</b></>
            ) : view === "hour" ? (
              <><b>{usd(m.rate.amount)}</b> {m.rate.phrase}, over {plural(m.rate.hours, "full-time hour")} ({WORK_HOURS_PER_DAY}-hour days, Monday to Friday)</>
            ) : (
              <>Your deals <b>{usd(m.totals.direct)}</b> · <b className="is-green">Overrides {usd(m.totals.override)}</b>{activeMode === "net" ? <> · <b className="is-red">Chargebacks -{usd(m.totals.chargebacks)}</b></> : null}</>
            )}
          </p>
        </div>

        {!referral && (
          <div className="money-board__controls">
            <div className="money-seg money-seg--net" role="group" aria-label="Chart shows">
              <button type="button" aria-pressed={mode === "gross"} onClick={() => setMode("gross")}>Earned</button>
              <button type="button" aria-pressed={mode === "net"} onClick={() => setMode("net")}>After chargebacks</button>
            </div>
          </div>
        )}

        <MoneyTrendChart buckets={m.buckets} view={view} mode={activeMode} selectedKey={selectedKey} up={up} onSelect={pick} referral={referral} />

        <div className="money-split">
          {referral ? (
            <>
              <Tile label="Referral earned" tone="green" icon={<Wallet className="size-3.5" aria-hidden />} value={m.totals.referral}
                hint={`${plural(Math.round(m.totals.referral / 100), "deal")} paid out × $100`} />
              <Tile label="Pending payout" tone="gold" icon={<Clock className="size-3.5" aria-hidden />} value={m.totals.referralPending}
                hint="Pays $100 when the policy is issued and paid" />
              <Tile label="Licensed would have paid" tone="cyan" icon={<TrendingUp className="size-3.5" aria-hidden />} value={m.totals.wouldPay}
                hint="70% commission, 6-month advance on the same deals" />
              <Tile label="Left on the table" tone="red" icon={<AlertTriangle className="size-3.5" aria-hidden />} value={left}
                hint={agent.licensed ? "Get your Ethos contract to keep the full commission" : "Get licensed to keep the full commission"} />
            </>
          ) : (
            <>
              <Tile label="Direct commission" tone="gold" icon={<Wallet className="size-3.5" aria-hidden />} value={m.totals.direct}
                hint={`${plural(m.totals.deals, "deal")} · ${usd(m.totals.ownAp)} premium at ${agent.pctUsed}%`} />
              <Tile label="Overrides" tone="green" icon={<Users className="size-3.5" aria-hidden />} value={m.totals.override}
                hint={m.totals.override > 0 ? `${usd(m.totals.teamAp)} team premium through ${plural(m.reports.length, "direct report")}` : agent.downline > 0 ? "No team production in this period" : "No team yet. Recruit to switch this on"} />
              <Tile label="Chargebacks" tone="red" icon={<ShieldAlert className="size-3.5" aria-hidden />} value={-m.totals.chargebacks}
                format={(v) => (Math.round(v) === 0 ? "$0" : usd(v))} hint={m.totals.chargebacks > 0 ? "Policies shown lost in this period" : "Nothing lost in this period"} />
              <Tile label="After chargebacks" tone="plain" icon={<ShieldCheck className="size-3.5" aria-hidden />} value={m.totals.net}
                on={mode === "net"} onClick={() => setMode(mode === "net" ? "gross" : "net")}
                hint={mode === "net" ? "Showing after chargebacks. Tap for earned" : "Tap to see the chart after chargebacks"} />
            </>
          )}
        </div>

        <dl className="money-facts">
          <div>
            <dt>{m.average.label}</dt>
            <dd>{view === "hour" ? perHourText(m.average.value) : usd(m.average.value)}<small>{m.average.basis}</small></dd>
          </div>
          <div>
            {m.pace !== null
              ? <><dt>On pace for</dt><dd>{usd(m.pace)}<small>{view === "year" ? "this year" : "this month"}, at your last-30-day pace</small></dd></>
              : <><dt>Best {view === "day" ? "day" : "month"}</dt><dd>{m.best ? (view === "hour" ? perHourText(bucketValue(m.best, view, activeMode)) : usd(bucketValue(m.best, view, activeMode))) : "—"}<small>{m.best?.label ?? "No money yet"}</small></dd></>}
          </div>
          <div>
            {referral
              ? <><dt>Per deal</dt><dd>{usd(100)}<small>once the policy is issued and paid</small></dd></>
              : view === "hour"
              ? <><dt>Per work day</dt><dd>{usd(m.rate.amount / m.rate.days)}<small>{m.rate.label} · {plural(m.rate.days, "work day")}</small></dd></>
              : <><dt>Per hour</dt><dd>{perHourText(m.rate.value)}<small>{m.rate.label} · 40-hour week</small></dd></>}
          </div>
          <div>
            <dt>Deals</dt>
            <dd>{m.totals.deals.toLocaleString()}<small>{usdCompact(m.totals.ownAp)} premium written</small></dd>
          </div>
        </dl>

        <p className="money-board__foot">
          <span className="money-board__brand">{APEX_BRAND.legalName}</span>
          <span>Estimated from posted production. Not a carrier statement.</span>
        </p>
      </section>

      <div className="money-grid">
        {referral ? (
          <>
            <Panel title="Your referral deals" icon={<Wallet className="size-4 is-green" aria-hidden />} total={usd(m.totals.referral + m.totals.referralPending)}>
              <p className="money-panel__note">Every deal you bring in pays <b>$100</b> once the policy is issued and paid. {m.period.label}: <b className="is-green">{usd(m.totals.referral)} paid out</b>, <b className="is-gold">{usd(m.totals.referralPending)} pending</b>.</p>
              {data.recent.filter((r) => r.kind === "direct").length === 0
                ? <p className="money-panel__empty">No deals yet. Your first one puts <b>$100</b> here.</p>
                : <ul className="money-rows">{recent.filter((r) => r.kind === "direct").map((r, i) => (
                    <li key={`${r.d}:${i}`} className="money-row">
                      <span className="money-row__name">{shortClient(r.client)}</span>
                      <span className="money-row__meta">{shortDay(r.d)}{r.carrier ? ` · ${r.carrier}` : ""} · {usd(r.ap)} premium</span>
                      <span className={cn("money-row__amount", r.state === "lost" ? "is-red" : r.state === "paid" ? "is-green" : "is-gold")}>
                        {r.state === "lost" ? "$0" : "$100"}
                        <small><span className={`money-state money-state--${r.state}`}>{r.state === "paid" ? "Paid out" : r.state === "lost" ? "Lost" : "Pending payout"}</span></small>
                      </span>
                    </li>
                  ))}</ul>}
              {data.recent.length > 8 && !moreRecent && <button type="button" className="money-link money-more" onClick={() => setMoreRecent(true)}>Show more</button>}
            </Panel>
            <Panel title={agent.licensed ? "Get your Ethos contract" : "Get licensed"} icon={<GraduationCap className="size-4 is-gold" aria-hidden />} total={usd(left)} totalTone="red">
              <p className="money-panel__note">
                The same deals pay <b>{usd(m.totals.wouldPay)}</b> to a licensed agent with an Ethos contract (70% commission, 6-month advance).
                That is <b>{usd(left)}</b> left on the table in {m.period.label}.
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
            <Panel title="Overrides: how your team pays you" icon={<Users className="size-4 is-green" aria-hidden />} total={usd(m.totals.override)} label="Overrides">
              {m.reports.length > 0 ? (
                <>
                  <p className="money-panel__note">You keep the gap between your <b>{agent.pctUsed}%</b> and each direct report's rate on everything their team writes. {m.period.label}.</p>
                  <ul className="money-rows">
                    {m.reports.map((r) => (
                      <li key={r.id} className="money-row">
                        <span className="money-row__name">{r.name}</span>
                        <span className="money-row__meta">{usd(r.ap)} premium · {plural(r.deals, "deal")} · you keep {r.spread}%{r.lost > 0 ? ` · -${usd(r.lost)} charged back` : ""}</span>
                        <span className="money-row__amount is-green">{usd(r.amount)}</span>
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
                <p className="money-panel__empty">Your team wrote nothing that pays you in {m.period.label}. When they post, you keep the gap between your <b>{agent.pctUsed}%</b> and their rate.</p>
              ) : spreadOnNew > 0 ? (
                <p className="money-panel__empty">No team yet. Every agent you bring in at 60% pays you <b>{spreadOnNew}%</b> of what they write. One agent writing $10,000 a month is <b>{usd(100 * spreadOnNew)}</b> a month to you without selling a policy.</p>
              ) : (
                <p className="money-panel__empty">Overrides start when your contract is above a new agent's 60%. Raise your level, then every recruit's production pays you the gap.</p>
              )}
            </Panel>

            <Panel title="How you get paid" icon={<Zap className="size-4 is-gold" aria-hidden />}>
              <dl className="money-formula">
                <div>
                  <dt>Your contract</dt>
                  <dd>
                    <span className="is-gold">{agent.pctUsed}%</span>{agent.ethosLevel ? ` · Ethos ${agent.ethosLevel}` : ""}
                    {agent.pct === null && <span className="is-dim"> · no rate on file yet, shown at the 60% starting rate</span>}
                    {agent.sheetLevel && agent.ethosLevel && agent.sheetLevel !== agent.ethosLevel && <span className="is-dim"> · the Ethos sheet shows {agent.sheetLevel}</span>}
                  </dd>
                </div>
                <div><dt>Your own deals</dt><dd>Annual premium × {agent.pctUsed}%. A $1,200 policy pays you <span className="is-gold">{usd(12 * agent.pctUsed)}</span>.</dd></div>
                <div><dt>Overrides</dt><dd>Team premium × (your {agent.pctUsed}% minus your direct report's rate). <span className="is-green">Paid on their whole team.</span></dd></div>
                <div><dt>Chargebacks</dt><dd>A policy the carrier shows lapsed or cancelled comes back out, in the period it was lost.</dd></div>
              </dl>
            </Panel>

            <Panel title="Latest money" icon={<Flame className="size-4 is-gold" aria-hidden />} wide>
              {data.recent.length === 0
                ? <p className="money-panel__empty">No deals yet. Your first posted deal lands here with what it pays you.</p>
                : <ul className="money-rows">{recent.map((r, i) => (
                    <li key={`${r.d}:${r.kind}:${i}`} className="money-row">
                      <span className="money-row__name">{r.kind === "override" ? `Override · ${people[r.seller ?? ""] ?? NO_NAME}` : shortClient(r.client)}</span>
                      <span className="money-row__meta">{shortDay(r.d)}{r.carrier ? ` · ${r.carrier}` : ""} · {usd(r.ap)} premium × {r.rate}%</span>
                      <span className={cn("money-row__amount", r.state === "lost" ? "is-red" : r.kind === "override" ? "is-green" : "is-gold")}>
                        {r.state === "lost" ? `-${usd(r.amount)}` : `+${usd(r.amount)}`}
                        <small><span className={`money-state money-state--${r.state}`}>{r.state === "paid" ? "In force" : r.state === "lost" ? "Charged back" : "Pending"}</span></small>
                      </span>
                    </li>
                  ))}</ul>}
              {data.recent.length > 8 && !moreRecent && <button type="button" className="money-link money-more" onClick={() => setMoreRecent(true)}>Show more</button>}
            </Panel>
          </>
        )}

        {extras && !data.viewingOther && (
          <Panel title="Protect your money" icon={<ShieldAlert className="size-4 is-red" aria-hidden />} wide>
            <div className="money-split">
              <Tile label="Chargeback balance" tone={extras.chargebacks.outstanding > 0 ? "red" : "green"} icon={<ShieldAlert className="size-3.5" aria-hidden />}
                value={extras.chargebacks.outstanding}
                hint={extras.chargebacks.outstanding > 0
                  ? `${plural(extras.chargebacks.outstanding_count, "chargeback")} outstanding with the carrier`
                  : extras.chargebacks.covered > 0 ? `Clear. ${usd(extras.chargebacks.covered)} covered so far` : "Clear. Keep it that way"} />
              <Tile label={save > 0 ? "Deals to save now" : "Policies in force"} tone={save > 0 ? "gold" : "green"} icon={<AlertTriangle className="size-3.5" aria-hidden />}
                value={save > 0 ? extras.deals.pending_ap + extras.at_risk.exposure : extras.deals.active}
                format={save > 0 ? usd : (v) => Math.round(v).toLocaleString()}
                hint={save > 0 ? `${extras.deals.pending} pending · ${extras.deals.at_risk} at risk · ${extras.at_risk.lapse_pending} about to lapse` : "Nothing at risk right now"}
                onClick={onViewPolicies} />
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
  return <MoneyBoardView data={board.data} extras={extras.data?.ok ? extras.data : null} onViewPolicies={onViewPolicies} />;
}
