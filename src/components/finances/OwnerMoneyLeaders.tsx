/**
 * Owner money board (Sam, 2026-12-08): "show in my dashboard the people who made the top amount of money, so I
 * can post and brag... flag agents who aren't making money and know an idea of what they're making."
 *
 * One admin-only call, galaxy_owner_money_leaders(start, end): every agent's direct commission, overrides,
 * referral money and chargebacks for the range on the same money model as the scoreboard, plus the licensed
 * active agents who made nothing and the rates that disagree with the Ethos sheet. The owner is kept off the
 * ranking (overrides on the whole agency would always be first) and shown beside it.
 *
 * Full-year headline (Sam, 2026-12-09): this is the board that gets posted, so every amount is the full first
 * year of the deals ("that's what they're gonna make") with the advance in the small line under it. No advance
 * length anywhere on it.
 */
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Crown, Flame, TrendingDown, TrendingUp } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { moneyRpc } from "@/hooks/useMoneyBoard";
import { advanceText, pctText, rangeStart, usd, NO_NAME, type MoneyRange } from "@/lib/moneyBoard";
import { cn } from "@/lib/utils";
import "./money-board.css";

export interface MoneyEarner {
  id: string; name: string | null; is_owner: boolean; licensed: boolean; referral_lane: boolean; pct: number | null;
  sheet_level: string | null; ethos_level: string | null; manager_name: string | null;
  direct: number; override: number; referral: number; referral_pending: number; chargebacks: number;
  gross: number; net: number; prev_gross: number; lifetime: number; deals: number; own_ap: number; team_ap: number;
  last_deal_on: string | null;
  /** Full first year of the same deals (the fields above are the advance). Missing on an older server. */
  full_direct?: number; full_override?: number; full_chargebacks?: number; full_gross?: number; full_net?: number; full_prev_gross?: number;
}
/** An earner's full-year figures, falling back to the advance figures when the server sent none. */
export const fullOf = (e: MoneyEarner) => ({
  direct: e.full_direct ?? e.direct, override: e.full_override ?? e.override, chargebacks: e.full_chargebacks ?? e.chargebacks,
  gross: e.full_gross ?? e.gross, net: e.full_net ?? e.net, prevGross: e.full_prev_gross ?? e.prev_gross,
});
export interface MoneyIdle {
  id: string; name: string | null; pct: number | null; manager_name: string | null; prev_gross: number; lifetime: number;
  last_deal_on: string | null; days_since_deal: number | null; joined_on: string | null;
}
export interface MoneyLeaders {
  ok: boolean; as_of: string; start: string; end: string;
  totals: {
    earners: number; paid_to_team: number; owner_gross: number; owner_net: number; chargebacks: number; not_earning: number; licensed_active: number;
    paid_to_team_full?: number; owner_gross_full?: number; owner_net_full?: number; chargebacks_full?: number;
  };
  earners: MoneyEarner[]; not_earning: MoneyIdle[];
  comp_mismatch: Array<{ id: string; name: string | null; pct: number; sheet_level: string; sheet_pct: number; lifetime: number }>;
}

type Range = MoneyRange;
const RANGES: Array<{ id: Range; label: string; noun: string }> = [
  { id: "today", label: "Today", noun: "today" }, { id: "week", label: "Week", noun: "this week" },
  { id: "month", label: "Month", noun: "this month" }, { id: "year", label: "Year", noun: "this year" },
];
const phoenixToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Phoenix" }).format(new Date());

/** "Last deal 8 days ago". A deal dated ahead of today reads as today, never as a negative count. */
function lastDealText(daysSince: number | null): string {
  if (daysSince === null) return "Never posted a deal";
  const days = Math.max(0, Math.round(daysSince));
  if (days === 0) return "Posted today";
  return `Last deal ${days} ${days === 1 ? "day" : "days"} ago`;
}


/** Presentation only; the data component below feeds it. */
export function OwnerMoneyLeadersView({ data, range, onRange, compact = false }: {
  data: MoneyLeaders; range: Range; onRange: (r: Range) => void; compact?: boolean;
}) {
  const [net, setNet] = useState(false);
  const [allIdle, setAllIdle] = useState(false);
  const [allRanked, setAllRanked] = useState(false);
  const noun = RANGES.find((r) => r.id === range)?.noun ?? "this month";
  // Headline: full first year. advance(): what the same deals pay up front, for the small line.
  const amount = (e: MoneyEarner) => (net ? fullOf(e).net : fullOf(e).gross);
  const advance = (e: MoneyEarner) => (net ? e.net : e.gross);
  const ranked = useMemo(() => data.earners.filter((e) => !e.is_owner && (net ? fullOf(e).net : fullOf(e).gross) > 0)
    .sort((a, b) => (net ? fullOf(b).net - fullOf(a).net : fullOf(b).gross - fullOf(a).gross)), [data.earners, net]);
  const t = data.totals;
  const pending = data.earners.filter((e) => !e.is_owner && e.gross === 0 && e.referral_pending > 0);
  const podium = ranked.slice(0, 3);
  const rest = allRanked ? ranked.slice(3) : ranked.slice(3, compact ? 8 : 13);
  const top = ranked[0] ? amount(ranked[0]) : 0;
  const idle = allIdle ? data.not_earning : data.not_earning.slice(0, compact ? 6 : 10);
  const meta = (e: MoneyEarner) => e.referral_lane
    ? `Referral lane · ${e.deals} ${e.deals === 1 ? "deal" : "deals"}${e.referral_pending > 0 ? ` · ${usd(e.referral_pending)} pending` : ""}`
    : `${e.pct ?? 60}% · ${e.deals} ${e.deals === 1 ? "deal" : "deals"} · own ${usd(fullOf(e).direct)}${fullOf(e).override > 0 ? ` · overrides ${usd(fullOf(e).override)}` : ""}${net && fullOf(e).chargebacks > 0 ? ` · -${usd(fullOf(e).chargebacks)} charged back` : ""}`;
  const trend = (e: MoneyEarner) => {
    const f = fullOf(e);
    if (f.prevGross <= 0) return f.gross > 0 ? <span className="is-green">new</span> : null;
    const p = (f.gross - f.prevGross) / f.prevGross;
    return <span className={p >= 0 ? "is-green" : "is-red"}>{pctText(p)}</span>;
  };

  return (
    <section className="money-leaders" aria-label="Top earners">
      <div className="money-leaders__head">
        <div>
          <p className="money-board__eyebrow"><Flame className="size-4" aria-hidden />Who is getting paid</p>
          <h2 className="money-leaders__title">Top earners {noun}</h2>
        </div>
        <div className="money-leaders__controls">
          <div className="money-seg" role="group" aria-label="Top earners range">
            {RANGES.map((r) => <button key={r.id} type="button" aria-pressed={range === r.id} onClick={() => onRange(r.id)}>{r.label}</button>)}
          </div>
          <div className="money-seg money-seg--net" role="group" aria-label="Top earners amounts">
            <button type="button" aria-pressed={!net} onClick={() => setNet(false)}>Expected</button>
            <button type="button" aria-pressed={net} onClick={() => setNet(true)}>After chargebacks</button>
          </div>
        </div>
      </div>

      <div className="money-leaders__strip">
        <div className="money-tile money-tile--gold"><p className="money-tile__label">Team expected commission</p><p className="money-tile__value">{usd((t.paid_to_team_full ?? t.paid_to_team) - (net ? t.chargebacks_full ?? t.chargebacks : 0))}</p><p className="money-advance">{advanceText(t.paid_to_team - (net ? t.chargebacks : 0))}</p><p className="money-tile__hint">{data.totals.earners} {data.totals.earners === 1 ? "agent" : "agents"} earning {noun}</p></div>
        <div className="money-tile money-tile--green"><p className="money-tile__label">Your expected commission</p><p className="money-tile__value">{usd(net ? t.owner_net_full ?? t.owner_net : t.owner_gross_full ?? t.owner_gross)}</p><p className="money-advance">{advanceText(net ? t.owner_net : t.owner_gross)}</p><p className="money-tile__hint">Your deals plus overrides on the agency</p></div>
        <div className="money-tile money-tile--red"><p className="money-tile__label">Chargebacks</p><p className="money-tile__value">{(t.chargebacks_full ?? t.chargebacks) > 0 ? `-${usd(t.chargebacks_full ?? t.chargebacks)}` : "$0"}</p>{t.chargebacks > 0 && <p className="money-advance">{advanceText(-t.chargebacks)}</p>}<p className="money-tile__hint">Team policies shown lost {noun}</p></div>
        <div className="money-tile money-tile--red"><p className="money-tile__label">Not earning</p><p className="money-tile__value">{data.totals.not_earning}</p><p className="money-tile__hint">of {data.totals.licensed_active} licensed active agents made $0 {noun}</p></div>
      </div>

      {podium.length === 0 ? (
        <p className="money-panel__empty">Nobody has posted a paying deal {noun} yet. The first one takes the top spot.</p>
      ) : (
        <ol className="money-podium" aria-label="Top three earners">
          {podium.map((e, i) => (
            <li key={e.id} className={`money-podium__spot money-podium__spot--${i + 1}`}>
              <span className="money-podium__rank">{i === 0 ? <Crown className="size-4" aria-hidden /> : i + 1}</span>
              <p className="money-podium__name">{e.name ?? NO_NAME}</p>
              <p className="money-podium__amount">{usd(amount(e))}</p>
              {!e.referral_lane && <p className="money-advance">{advanceText(advance(e))}</p>}
              <p className="money-podium__meta">{meta(e)}</p>
              <p className="money-podium__meta">{trend(e)}{fullOf(e).prevGross > 0 ? " vs the period before" : ""}</p>
            </li>
          ))}
        </ol>
      )}

      {rest.length > 0 && (
        <ol className="money-rows" start={4} aria-label="More earners">
          {rest.map((e, i) => (
            <li key={e.id} className="money-row">
              <span className="money-row__name"><span className="money-rank">{i + 4}</span>{e.name ?? NO_NAME}</span>
              <span className="money-row__meta">{meta(e)}</span>
              <span className="money-row__amount is-gold">{usd(amount(e))}{!e.referral_lane && <small>{advanceText(advance(e))}</small>}<small>{trend(e)}</small></span>
              <span className="money-row__bar money-row__bar--gold" aria-hidden><i style={{ width: `${top > 0 ? Math.max((amount(e) / top) * 100, 2) : 0}%` }} /></span>
            </li>
          ))}
        </ol>
      )}
      {!allRanked && ranked.length > 3 + rest.length && <button type="button" className="money-link money-more" onClick={() => setAllRanked(true)}>Show all {ranked.length} earners</button>}

      {pending.length > 0 && (
        <p className="money-panel__note">Referral money waiting on a paid policy: {pending.map((e) => `${e.name ?? NO_NAME} ${usd(e.referral_pending)}`).join(" · ")}</p>
      )}

      <div className="money-leaders__section">
        <div className="money-panel__head">
          <h3 className="money-panel__title"><AlertTriangle className="size-4 money-flag" aria-hidden />Not making money {noun}</h3>
          <span className="money-panel__total money-panel__total--red">{data.totals.not_earning} of {data.totals.licensed_active}</span>
        </div>
        {data.not_earning.length === 0 ? (
          <p className="money-panel__empty">Every licensed active agent has money on the board {noun}.</p>
        ) : (
          <>
            <p className="money-panel__note">Licensed, active and at $0. Most recent sellers first: they are the fastest to get back on the board.</p>
            <ul className="money-rows">
              {idle.map((a) => (
                <li key={a.id} className="money-row">
                  <span className="money-row__name">{a.name ?? NO_NAME}</span>
                  <span className="money-row__meta">
                    {lastDealText(a.days_since_deal)}
                    {a.manager_name ? ` · under ${a.manager_name}` : ""}{a.lifetime > 0 ? ` · ${usd(a.lifetime)} all time` : ""}
                  </span>
                  <span className="money-row__amount is-red">$0<small>{a.prev_gross > 0 ? <><TrendingDown className="inline size-3.5" aria-hidden /> was {usd(a.prev_gross)}</> : "no money before"}</small></span>
                </li>
              ))}
            </ul>
            {!allIdle && data.not_earning.length > idle.length && <button type="button" className="money-link money-more" onClick={() => setAllIdle(true)}>Show all {data.not_earning.length}</button>}
          </>
        )}
      </div>

      {data.comp_mismatch.length > 0 && (
        <div className="money-leaders__section">
          <h3 className="money-panel__title"><TrendingUp className="size-4 is-gold" aria-hidden />Rates to check against the Ethos sheet</h3>
          <p className="money-panel__note">These agents are paid here at a rate that differs from the level on the Ethos sheet. The numbers above use the rate on the left.</p>
          <ul className="money-rows">
            {data.comp_mismatch.map((c) => (
              <li key={c.id} className="money-row">
                <span className="money-row__name">{c.name ?? NO_NAME}</span>
                <span className="money-row__meta">Ethos sheet: {c.sheet_level} ({c.sheet_pct}%)</span>
                <span className="money-row__amount">{c.pct}%<small>used here</small></span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="money-board__foot"><span className="money-board__brand">Owner view</span><span>{data.start === data.end ? data.start : `${data.start} to ${data.end}`} · estimated from posted production</span></p>
    </section>
  );
}

export function OwnerMoneyLeaders({ compact = false, className }: { compact?: boolean; className?: string }) {
  const { user, isAdmin } = useAuth();
  const [range, setRange] = useState<Range>("month");
  const today = phoenixToday();
  const start = rangeStart(range, today);
  const query = useQuery({
    queryKey: ["galaxy-owner-money-leaders", user?.id ?? null, start, today],
    enabled: Boolean(user?.id) && isAdmin, staleTime: 60_000, retry: 1, placeholderData: (previous) => previous,
    queryFn: () => moneyRpc<MoneyLeaders>("galaxy_owner_money_leaders", { p_start: start, p_end: today }),
  });
  if (!isAdmin) return null;
  if (query.isPending) return <div className={cn("money-skeleton", className)} role="status" aria-label="Loading top earners" />;
  if (query.isError || !query.data?.ok) {
    return (
      <p role="alert" className={cn("money-alert money-panel", className)}>
        <AlertTriangle className="size-4" aria-hidden />
        <span>Top earners did not load. <button type="button" className="money-link" onClick={() => query.refetch()}>Try again</button></span>
      </p>
    );
  }
  return <div className={className}><OwnerMoneyLeadersView data={query.data} range={range} onRange={setRange} compact={compact} /></div>;
}

export default OwnerMoneyLeaders;
