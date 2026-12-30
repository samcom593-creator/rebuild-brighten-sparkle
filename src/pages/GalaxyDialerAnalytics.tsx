import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Loader2 } from "lucide-react";
import { Bar, BarChart, CartesianGrid, ComposedChart, Line, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { isDialerOwner } from "@/lib/samOnly";
import { loadOwnerDialerFloor, OWNER_DIALER_FLOOR_KEY } from "@/lib/galaxyDialerQueries";
import { VeteransPickupReport } from "@/components/dialer/VeteransPickupReport";
import { DialerSalesCard } from "@/components/dialer/DialerSalesCard";
import { ANALYTICS_KEY, deltaPct, hourLabel, money, pct, phoenixClock, readToday, talkTime, type AgentRow, type DialerAnalytics } from "@/lib/galaxyDialerAnalytics";
import "@/styles/galaxy-dialer-analytics.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

const RED = "hsl(0 78% 46%)";
const GREEN = "#39f58f";
const WHITE = "hsla(350, 70%, 86%, 0.55)"; // soft rose-white: a white haze on black reads grey

type SortKey = keyof Pick<AgentRow, "name" | "dials" | "convos" | "talk_s" | "deals" | "ap" | "close_rate" | "convo_rate" | "ap_per_hour" | "dials_today" | "deals_today">;
const COLS: { key: SortKey; label: string; fmt: (a: AgentRow) => string; money?: boolean }[] = [
  { key: "name", label: "Agent", fmt: (a) => a.name },
  { key: "dials_today", label: "Dials today", fmt: (a) => a.dials_today.toLocaleString() },
  { key: "deals_today", label: "Deals today", fmt: (a) => String(a.deals_today), money: true },
  { key: "dials", label: "Dials", fmt: (a) => a.dials.toLocaleString() },
  { key: "convos", label: "Convos", fmt: (a) => a.convos.toLocaleString() },
  { key: "convo_rate", label: "Convo rate", fmt: (a) => pct(a.convo_rate) },
  { key: "talk_s", label: "Talk time", fmt: (a) => talkTime(a.talk_s) },
  { key: "deals", label: "Deals", fmt: (a) => String(a.deals), money: true },
  { key: "ap", label: "AP", fmt: (a) => money(a.ap), money: true },
  { key: "close_rate", label: "Close rate", fmt: (a) => pct(a.close_rate) },
  { key: "ap_per_hour", label: "AP per talk hour", fmt: (a) => money(a.ap_per_hour), money: true },
];

function Delta({ today, base }: { today: number; base: number }) {
  const d = deltaPct(today, base);
  if (d === null || d === 0) return null;
  return <span className={d > 0 ? "gda__delta gda__delta--up" : "gda__delta gda__delta--down"}>{d > 0 ? "+" : ""}{d}%</span>;
}

/**
 * The owner's read on the dialer floor: today against a normal day, in words first and charts second.
 * Sam, 2026-12-09: "Make the analytics flawless ... Break that down, why that happened, what occurred, what was different."
 */
export default function GalaxyDialerAnalytics() {
  const { user, isAdmin } = useAuth();
  const showPickup = isDialerOwner(user?.id, isAdmin);
  const pickup = useQuery({
    queryKey: OWNER_DIALER_FLOOR_KEY,
    queryFn: loadOwnerDialerFloor,
    enabled: showPickup,
    refetchInterval: 60_000,
    staleTime: 20_000,
    retry: 1,
  });
  const [days, setDays] = useState(14);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: "dials_today", dir: -1 });
  const [who, setWho] = useState("");
  const [only, setOnly] = useState<"all" | "today" | "deals" | "off" | "nodeal">("all");
  const q = useQuery({
    queryKey: [...ANALYTICS_KEY, days], refetchInterval: 60_000, staleTime: 30_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_dialer_analytics", { p_days: days });
      if (error) throw new Error(error.message);
      return data as DialerAnalytics;
    },
  });
  const a = q.data;
  const read = useMemo(() => (a ? readToday(a) : null), [a]);
  const agents = useMemo(() => {
    const words = who.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = (a?.agents ?? []).filter((r) => words.every((w) => r.name.toLowerCase().includes(w))).filter((r) =>
      only === "today" ? r.dials_today > 0 : only === "deals" ? r.deals > 0 : only === "off" ? r.dials_today === 0 : only === "nodeal" ? r.dials >= 100 && r.deals === 0 : true);
    rows.sort((x, y) => {
      const vx = x[sort.key], vy = y[sort.key];
      if (typeof vx === "string" && typeof vy === "string") return vx.localeCompare(vy) * sort.dir;
      return (Number(vx) - Number(vy)) * sort.dir || y.dials_today - x.dials_today || y.dials - x.dials;
    });
    return rows;
  }, [a, sort, who, only]);
  const t = a?.today_row;
  const b = a?.baseline;
  const byDay = (a?.by_day ?? []).map((r) => ({ ...r, label: r.d.slice(5).replace("-", "/") }));
  const hours = (a?.hours ?? []).map((h) => ({ ...h, label: hourLabel(h.h) }));
  const clickSort = (key: SortKey) => setSort((s) => (s.key === key ? { key, dir: s.dir === 1 ? -1 : 1 } : { key, dir: key === "name" ? 1 : -1 }));

  return (
    <main className="gda" aria-label="Galaxy Dialer analytics">
      <header className="gda__bar">
        <Link to="/dashboard/dialer" className="gda__back"><ArrowLeft className="size-4" aria-hidden />Dialer</Link>
        <h1 className="gda__title">Floor <span>analytics</span></h1>
        <div className="gda__range" role="tablist" aria-label="Days shown">
          {[7, 14, 30].map((n) => <button key={n} type="button" role="tab" aria-selected={days === n} className={days === n ? "is-on" : ""} onClick={() => setDays(n)}>{n} days</button>)}
        </div>
        {a ? <span className="gda__asof">Phoenix time · updated {phoenixClock(a.as_of)}</span> : null}
      </header>

      {showPickup ? (
        <VeteransPickupReport reports={pickup.data?.pickup} />
      ) : null}

      {q.isLoading ? <p className="gda__note"><Loader2 className="mr-2 inline size-4 animate-spin" aria-hidden />Reading the floor.</p> : null}
      {q.isError ? <p className="gda__note" role="alert">The numbers did not load: {(q.error as Error).message}</p> : null}

      {a && b && read ? (
        <>
          <dl className="gda__tiles" aria-label="Today against a normal day">
            <div className="gda__tile"><dt>Dials today</dt><dd>{(t?.dials ?? 0).toLocaleString()}<Delta today={t?.dials ?? 0} base={b.dials_sofar} /><small>normal by now {b.dials_sofar.toLocaleString()} · full day {b.dials.toLocaleString()}</small></dd></div>
            <div className="gda__tile"><dt>People dialing</dt><dd>{t?.dialers ?? 0}<Delta today={t?.dialers ?? 0} base={b.dialers} /><small>normal {b.dialers}</small></dd></div>
            <div className="gda__tile"><dt>Conversations</dt><dd>{t?.convos ?? 0}<small>60 s or longer · normal {b.convos}</small></dd></div>
            <div className="gda__tile"><dt>Talk time</dt><dd>{talkTime(t?.talk_s)}<small>normal {talkTime(b.talk_s)}</small></dd></div>
            <div className="gda__tile gda__tile--money"><dt>Deals today</dt><dd>{t?.deals ?? 0}<small>normal {b.deals}</small></dd></div>
            <div className="gda__tile gda__tile--money"><dt>AP today</dt><dd>{money(t?.ap)}<small>normal {money(b.ap)}</small></dd></div>
          </dl>

          <div className="gda__grid" style={{ marginTop: "1rem" }}>
            <section className={`gda__card gda__card--wide gda__read gda__read--${read.verdict}`} aria-label="Why today looks like this">
              <h2>Why today looks like this</h2>
              <p className="gda__verdict">{read.headline}</p>
              <ul className="gda__list">{read.what.map((w) => <li key={w}>{w}</li>)}</ul>
              <p className="gda__sub">What to do</p>
              <ul className="gda__list gda__list--fix">{read.fix.map((w) => <li key={w}>{w}</li>)}</ul>
            </section>

            <DialerSalesCard days={a.days} />

            <section className="gda__card">
              <h2>Dials by hour · today vs a normal day</h2>
              <div className="gda__chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={hours} margin={{ top: 8, right: 8, left: -16, bottom: 0 }} barGap={1}>
                    <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.08)" />
                    <XAxis dataKey="label" tick={{ fontSize: 13, fill: "rgba(255,255,255,0.7)" }} axisLine={false} tickLine={false} />
                    <YAxis tick={{ fontSize: 13, fill: "rgba(255,255,255,0.7)" }} axisLine={false} tickLine={false} />
                    <Tooltip cursor={{ fill: "rgba(255,255,255,0.06)" }} contentStyle={{ background: "#0b0b0b", border: "1px solid rgba(255,255,255,0.3)", borderRadius: 8, color: "#fff" }} labelStyle={{ color: "#fff" }} />
                    <Bar dataKey="base" name="Normal day" fill={WHITE} isAnimationActive={false} radius={[3, 3, 0, 0]} />
                    <Bar dataKey="today" name="Today" fill={RED} isAnimationActive={false} radius={[3, 3, 0, 0]} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <p className="gda__legend"><span><i style={{ background: RED }} />Today</span><span><i style={{ background: WHITE }} />Normal day (last 10 weekdays)</span></p>
            </section>

            <section className="gda__card">
              <h2>Last {a.days} days · dials and deals</h2>
              <div className="gda__chart">
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart data={byDay} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="rgba(255,255,255,0.08)" />
                    <XAxis dataKey="label" tick={{ fontSize: 13, fill: "rgba(255,255,255,0.7)" }} axisLine={false} tickLine={false} />
                    <YAxis yAxisId="dials" tick={{ fontSize: 13, fill: "rgba(255,255,255,0.7)" }} axisLine={false} tickLine={false} />
                    <YAxis yAxisId="deals" orientation="right" tick={{ fontSize: 13, fill: GREEN }} axisLine={false} tickLine={false} allowDecimals={false} />
                    <Tooltip cursor={{ fill: "rgba(255,255,255,0.06)" }} contentStyle={{ background: "#0b0b0b", border: "1px solid rgba(255,255,255,0.3)", borderRadius: 8, color: "#fff" }} labelStyle={{ color: "#fff" }} formatter={(v: number, name: string) => (name === "AP" ? money(v) : v.toLocaleString())} />
                    <Bar yAxisId="dials" dataKey="dials" name="Dials" fill={RED} isAnimationActive={false} radius={[3, 3, 0, 0]} />
                    <Line yAxisId="deals" type="monotone" dataKey="deals" name="Deals" stroke={GREEN} strokeWidth={3} dot={{ r: 3, fill: GREEN }} isAnimationActive={false} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
              <p className="gda__legend"><span><i style={{ background: RED }} />Dials</span><span><i style={{ background: GREEN }} />Deals</span></p>
            </section>

            <section className="gda__card gda__card--wide">
              <h2>Agents · most dials today first · tap a column to sort</h2>
              <div className="gda__filters">
                <input className="gda__who" value={who} onChange={(e) => setWho(e.target.value)} placeholder="Find an agent" aria-label="Find an agent" />
                <div className="gda__range" role="tablist" aria-label="Show">
                  {([["all", "Everyone"], ["today", "Dialing today"], ["off", "Not dialing today"], ["deals", "Has deals"], ["nodeal", "100+ dials, no deal"]] as const).map(([k, l]) => (
                    <button key={k} type="button" role="tab" aria-selected={only === k} className={only === k ? "is-on" : ""} onClick={() => setOnly(k)}>{l}</button>
                  ))}
                </div>
                <span className="gda__asof">{agents.length} of {a.agents.length}</span>
              </div>
              <div className="gda__scroll">
                <table className="gda__table">
                  <thead>
                    <tr>{COLS.map((c) => <th key={c.key} className={sort.key === c.key ? "is-on" : ""} onClick={() => clickSort(c.key)} aria-sort={sort.key === c.key ? (sort.dir === 1 ? "ascending" : "descending") : "none"}>{c.label}{sort.key === c.key ? (sort.dir === 1 ? " ▲" : " ▼") : ""}</th>)}</tr>
                  </thead>
                  <tbody>
                    {agents.map((r) => (
                      <tr key={r.key} className={r.dials_today === 0 && r.days_active >= 3 ? "is-off" : ""}>
                        {COLS.map((c) => <td key={c.key} className={c.money && Number(r[c.key]) > 0 ? "is-money" : ""}>{c.fmt(r)}</td>)}
                      </tr>
                    ))}
                    {agents.length === 0 ? <tr><td colSpan={COLS.length}>{a.agents.length ? "Nobody matches that filter." : "No dialing in this window."}</td></tr> : null}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="gda__card">
              <h2>Regulars not dialing today</h2>
              {a.missing_today.length ? <ul className="gda__names">{a.missing_today.map((n) => <li key={n}>{n}</li>)}</ul> : <p className="gda__note">Everyone who usually dials has dialed today.</p>}
              <p className="gda__note" style={{ marginTop: "0.5rem" }}>A regular made 100+ dials in the last 10 days.</p>
            </section>

            <section className="gda__card">
              <h2>Selling without the dialer · last {a.days} days</h2>
              {a.sellers_not_dialing.length ? <ul className="gda__names gda__names--money">{a.sellers_not_dialing.map((s) => <li key={s.name}>{s.name} · {s.deals} {s.deals === 1 ? "deal" : "deals"} · {money(s.ap)}</li>)}</ul> : <p className="gda__note">Every deal in this window came from someone who dialed.</p>}
              <p className="gda__note" style={{ marginTop: "0.5rem" }}>Deals posted by agents with no dialer calls in the window. Referrals, flips, or calls off the dialer.</p>
            </section>

            <section className="gda__card gda__card--wide">
              <h2>Day by day</h2>
              <div className="gda__scroll">
                <table className="gda__table">
                  <thead><tr><th>Day</th><th>Dials</th><th>People</th><th>Convos</th><th>Talk time</th><th>Deals</th><th>AP</th></tr></thead>
                  <tbody>
                    {[...byDay].reverse().map((r) => (
                      <tr key={r.d}>
                        <td>{r.d}</td><td>{r.dials.toLocaleString()}</td><td>{r.dialers}</td><td>{r.convos}</td><td>{talkTime(r.talk_s)}</td>
                        <td className={r.deals > 0 ? "is-money" : ""}>{r.deals}</td><td className={r.ap > 0 ? "is-money" : ""}>{money(r.ap)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </>
      ) : null}
    </main>
  );
}
