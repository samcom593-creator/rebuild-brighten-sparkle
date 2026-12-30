import { useEffect, useState, type SyntheticEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { LEAD_GRADES, LEAD_TYPES, LEAD_TYPE_CODES, POLICYHOLDER_OPTION, STATE_CODES, expandOptions, optionLabel, poolLeads, type PoolCounts, byActivityToday, campaignLabel, campaignStanding, campaignStates, countAge, formatCallClock, LIVE_LABEL, liveFloor, liveNeedsLook, noRealLeads, parseCampaign, seatDay, seatNow, talkToday, type DialerFloor, type FloorCampaign, type FloorSeat, type UnseatedDialerAgent } from "@/lib/galaxyDialer";
import { OWNER_DUES_KEY, ownerDuesText, type OwnerDues } from "@/lib/galaxyDialerDues";
import { GALAXY_SEATS_KEY } from "@/components/leads/galaxySeats";
import { GalaxyDialerOwnerDues } from "@/components/dialer/GalaxyDialerDues";
import { DIALER_SESSION_KEY, MY_DIALER_LEADS_KEY, OWNER_DIALER_FLOOR_KEY, loadOwnerDialerFloor } from "@/lib/galaxyDialerQueries";
import { VeteransPickupReport } from "@/components/dialer/VeteransPickupReport";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };
const KEY = OWNER_DIALER_FLOOR_KEY;

async function call(fn: string, args?: Record<string, unknown>): Promise<DialerFloor> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as DialerFloor;
}

/**
 * The owner's menu on Galaxy Dialer: leads in every state, who is on, and a switch per agent.
 * Sam, 2026-12-09: "confirm leads are there give more of a menu and more options to get my team on it".
 */
/** The owner picks the states one seat dials. Empty = back to the licence list. */
function SeatStates({ seat, onSave, saving, counts }: { seat: FloorSeat; onSave: (states: string[], types: string[]) => Promise<unknown>; saving: boolean; counts?: PoolCounts | null }) {
  const [open, setOpen] = useState(false);
  // Sam 2026-12-10: "every time I delete states ... they're just resetting". A save that failed used to close the
  // picker with no word, so the old states came back. Now it stays open until the dialer confirms, and says why if not.
  const [saveError, setSaveError] = useState<string | null>(null);
  // "Back to licence" wipes what Sam set, so it takes a second tap.
  const [confirmClear, setConfirmClear] = useState(false);
  const save = (states: string[], opts: string[]) => {
    setSaveError(null);
    onSave(states, opts).then(() => setOpen(false), (e: unknown) => setSaveError(e instanceof Error ? e.message : "Not saved. Try again."));
  };
  const [picked, setPicked] = useState<string[]>(seat.states);
  const [types, setTypes] = useState<string[]>(seat.types ?? []);
  // A whole type (VET) and its grades (VETA..VETD) are one choice each way: ticking a grade splits the type into grades.
  const flipType = (t: string) => setTypes((p) => (p.includes(t) ? p.filter((c) => c !== t) : [...p.filter((c) => !(c.length === 4 && c.startsWith(t))), t]));
  const flipGrade = (code: string) => setTypes((p) => {
    const type = code.slice(0, 3);
    const grades = p.includes(type) ? LEAD_GRADES.map((g) => type + g) : p.filter((c) => c.startsWith(type) && c.length === 4);
    const next = grades.includes(code) ? grades.filter((c) => c !== code) : [...grades, code];
    const rest = p.filter((c) => c !== type && !(c.length === 4 && c.startsWith(type)));
    return next.length === LEAD_GRADES.length ? [...rest, type] : [...rest, ...next];
  });
  const has = (code: string) => types.includes(code) || types.includes(code.slice(0, 3));
  const typeWords = seat.types?.length ? seat.types.map(optionLabel).join(", ") : "every lead type";
  const leadsFor = (opts: string[]) => poolLeads(counts, picked, opts);
  const pickedTotal = leadsFor(expandOptions(types));
  const stateWords = seat.states.length >= STATE_CODES.length ? "Every state" : seat.states.length ? seat.states.join(", ") : "No state yet";
  const toggle = (code: string) => setPicked((p) => (p.includes(code) ? p.filter((c) => c !== code) : [...p, code]));
  if (!open) {
    return (
      <button type="button" className="gdm__states" onClick={() => { setPicked(seat.states); setTypes(seat.types ?? []); setSaveError(null); setConfirmClear(false); setOpen(true); }} aria-label={`Change the states ${seat.name} dials`}>
        {stateWords} · {typeWords}{seat.states_by_owner ? " · set by you" : ""}<span>Change</span>
      </button>
    );
  }
  return (
    <div className="gdm__pick" role="group" aria-label={`States for ${seat.name}`}>
      <div className="gdm__pick-quick">
        <small>{picked.length} {picked.length === 1 ? "state" : "states"} picked</small>
        <button type="button" className="gdm__pick-plain" onClick={() => setPicked([...STATE_CODES])}>All states</button>
        <button type="button" className="gdm__pick-plain" onClick={() => setPicked([])}>Clear</button>
      </div>
      <div className="gdm__pick-grid">
        {STATE_CODES.map((code) => (
          <label key={code} className={picked.includes(code) ? "is-on" : undefined}>
            <input type="checkbox" checked={picked.includes(code)} onChange={() => toggle(code)} />{code}
          </label>
        ))}
      </div>
      <div className="gdm__pick-types" role="group" aria-label="Lead options">
        <small>Lead options (none ticked = every type and grade, no policyholders){counts ? ` · ${pickedTotal.toLocaleString("en-US")} leads in these states` : ""}</small>
        {LEAD_TYPE_CODES.map((t) => (
          <div key={t} className="gdm__pick-row" role="group" aria-label={LEAD_TYPES[t]}>
            <label className={types.includes(t) ? "is-on" : undefined}>
              <input type="checkbox" checked={types.includes(t)} onChange={() => flipType(t)} />{LEAD_TYPES[t]}
            </label>
            {LEAD_GRADES.map((g) => {
              const code = t + g; const n = leadsFor([code]);
              return (
                <label key={code} className={has(code) ? "is-on" : undefined} title={`${optionLabel(code)}: ${n.toLocaleString("en-US")} leads in the picked states`}>
                  <input type="checkbox" checked={has(code)} onChange={() => flipGrade(code)} />{g}{counts ? <em>{n.toLocaleString("en-US")}</em> : null}
                </label>
              );
            })}
          </div>
        ))}
        <div className="gdm__pick-row" role="group" aria-label="Policyholders">
          <label className={types.includes(POLICYHOLDER_OPTION) ? "is-on" : undefined}>
            <input type="checkbox" checked={types.includes(POLICYHOLDER_OPTION)} onChange={() => flipType(POLICYHOLDER_OPTION)} />Policyholders
            {counts ? <em>{leadsFor([POLICYHOLDER_OPTION]).toLocaleString("en-US")}</em> : null}
          </label>
        </div>
      </div>
      <div className="gdm__pick-actions">
        <button type="button" className="gdm__pick-save" disabled={saving || picked.length === 0} onClick={() => save(picked, types)}>
          {saving ? "Saving…" : `Save · ${picked.length} ${picked.length === 1 ? "state" : "states"}`}
        </button>
        <button type="button" className="gdm__pick-plain" disabled={saving} onClick={() => { if (confirmClear) save([], []); else setConfirmClear(true); }}>{confirmClear ? "Tap again: clear your states" : "Back to licence"}</button>
        <button type="button" className="gdm__pick-plain" onClick={() => setOpen(false)}>Cancel</button>
      </div>
      {saveError ? <p className="gdm__pick-error" role="alert">Not saved: {saveError}</p> : null}
    </div>
  );
}

/** One seat's day: calls, talk time and calls per hour, then what happened and where the signed-in time went. */
function SeatToday({ seat }: { seat: FloorSeat }) {
  const day = seatDay(seat);
  return (
    <div className="gdm__today">
      <span>
        {seat.calls_today} {seat.calls_today === 1 ? "call" : "calls"} · {talkToday(seat.talk_today)} talk
        {day.perHour !== null ? <> · <b>{day.perHour}</b>/hr</> : null}
      </span>
      <span className="gdm__daychips">
        <em className="gdm__daychip gdm__daychip--plain">{seat.apps_today ?? "—"} apps</em>
        <em className="gdm__daychip gdm__daychip--plain">{seat.talks_today ?? "—"} calls 1 min+</em>
        <em className="gdm__daychip gdm__daychip--plain">{seat.talks_5m_today ?? "—"} calls 5 min+</em>
        <em className="gdm__daychip gdm__daychip--plain">{seat.callbacks_today ?? "—"} callbacks</em>
      </span>
      {day.split.length > 0 ? (
        <span
          className="gdm__split" role="img"
          aria-label={`Signed in ${talkToday(day.signedIn)}: ${day.split.map((p) => `${p.label.toLowerCase()} ${Math.round(p.pct)}%`).join(", ")}`}
        >
          {day.split.map((p) => <i key={p.key} className={`gdm__split--${p.key}`} style={{ width: `${p.pct}%` }} title={`${p.label}: ${talkToday(p.secs)}`} />)}
        </span>
      ) : null}
      {day.chips.length > 0 ? (
        <span className="gdm__daychips">{day.chips.filter((c) => !/ of 1 min\+$|call-back.* set$/.test(c.text)).map((c) => <em key={c.text} className={`gdm__daychip gdm__daychip--${c.tone}`}>{c.text}</em>)}</span>
      ) : null}
    </div>
  );
}

/**
 * Live floor (Sam 12-10: "very cluttered, make tracking agents easy"): only the people signed in right now, one line
 * each, busiest first. Red = look at this one (paused 10 min+, or stuck saving an outcome 2 min+).
 */
function LiveFloor({ seats, now, fresh }: { seats: FloorSeat[]; now: number; fresh: boolean }) {
  const rows = liveFloor(seats, now, fresh);
  const count = (g: string) => rows.filter((r) => r.group === g).length;
  return (
    <section aria-labelledby="gdm-live" className="gdl">
      <h3 id="gdm-live" className="gdm__h">Live floor<small>{rows.length === 0 ? "Nobody is signed in to the dialer right now." : `${count("call")} on a call · ${count("wait")} waiting · ${count("wrap")} saving · ${count("paused")} paused`}</small></h3>
      {rows.length ? (
        <ul className="gdl__rows">
          {rows.map((r) => {
            const day = seatDay(r.seat);
            const look = liveNeedsLook(r);
            const sales = r.seat.sales_today ?? 0;
            return (
              <li key={r.seat.user_id} className={`gdl__row gdl__row--${r.group}${look ? " is-look" : ""}`}>
                <i className="gdl__dot" aria-hidden />
                <b className="gdl__name">{r.seat.mine ? `${r.seat.name} (you)` : r.seat.name}</b>
                <span className="gdl__what">{LIVE_LABEL[r.group]}{r.since !== null ? <em>{formatCallClock(r.since)}</em> : null}</span>
                <span className="gdl__nums">
                  <span><b>{r.seat.calls_today}</b> calls</span>
                  <span><b>{r.seat.talks_today ?? 0}</b> talks</span>
                  {day.perHour !== null ? <span><b>{day.perHour}</b>/hr</span> : null}
                  {sales > 0 ? <span className="gdl__sale"><b>{sales}</b> {sales === 1 ? "sale" : "sales"}</span> : null}
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}

const FOLD_KEY = "galaxy-dialer:owner-open";
function readFold(): Record<string, boolean> {
  try { return JSON.parse(window.localStorage.getItem(FOLD_KEY) ?? "{}") as Record<string, boolean>; } catch { return {}; }
}

const activitySorts = {
  calls_today: "Calls handled",
  apps_today: "Apps posted",
  talks_today: "Calls 1 min+",
  talks_5m_today: "Calls 5 min+",
  callbacks_today: "Callbacks set",
} as const;
const activityPresence = {
  all: "All agents",
  ready: "Ready",
  incall: "On a call",
  paused: "Paused",
  offline: "Offline",
  "wait-60": "Waiting 1 min+",
  "pause-10": "Paused 10 min+",
  "no-calls": "No calls yet",
  "no-seat": "Needs a seat",
} as const;
type ActivitySort = keyof typeof activitySorts;
type ActivityPresence = keyof typeof activityPresence;
type ActivityRow = { key: string; name: string; seat?: FloorSeat; agent?: UnseatedDialerAgent };
function activityRows(seats: FloorSeat[], unseated: UnseatedDialerAgent[]): ActivityRow[] {
  return [
    ...seats.map((seat) => ({ key: seat.user_id, name: seat.name, seat })),
    ...unseated.map((agent) => ({ key: agent.agent_id, name: agent.name, agent })),
  ];
}
function activityValue(row: ActivityRow, key: ActivitySort): number {
  return row.seat?.[key] ?? (key === "apps_today" ? row.agent?.apps_today ?? 0 : 0);
}

export function GalaxyDialerOwnerMenu() {
  const cache = useQueryClient();
  // Sam 12-10: "I switched the leads I want to dial, and it keeps saying I'm dialing Hawaii". A change here (his own seat's
  // states, a line or a seat switched) must reach the dial page behind this menu before he presses Start, not minutes later.
  const mySeatChanged = () => {
    void cache.invalidateQueries({ queryKey: DIALER_SESSION_KEY });
    void cache.invalidateQueries({ queryKey: MY_DIALER_LEADS_KEY });
  };
  // Sam 12-28: the seat switch moves that person's leads too, so Lead Manager must not show the old state.
  const leadsMoved = () => { for (const queryKey of [GALAXY_SEATS_KEY, ["access-switchboard"], ["lead-holders"]]) void cache.invalidateQueries({ queryKey }); };
  const floor = useQuery({ queryKey: KEY, queryFn: loadOwnerDialerFloor, refetchInterval: 30_000, staleTime: 10_000, retry: 1 });
  const move = useMutation({
    mutationFn: (seat: { user: string; on: boolean }) => call("galaxy_owner_dialer_seat", { p_user_id: seat.user, p_on: seat.on }),
    onMutate: () => cache.cancelQueries({ queryKey: KEY }),
    onSuccess: (data) => { cache.setQueryData(KEY, data); void cache.invalidateQueries({ queryKey: OWNER_DUES_KEY }); mySeatChanged(); leadsMoved(); },
  });
  const flip = useMutation({
    mutationFn: (c: { id: string; on: boolean }) => call("galaxy_owner_dialer_campaign", { p_id: c.id, p_on: c.on }),
    onMutate: () => cache.cancelQueries({ queryKey: KEY }),
    onSuccess: (data) => { cache.setQueryData(KEY, data); mySeatChanged(); },
  });
  const pick = useMutation({
    mutationFn: (v: { user: string; states: string[]; types: string[] }) => call("galaxy_owner_dialer_seat_states", { p_user_id: v.user, p_states: v.states, p_types: v.types.length ? v.types : null }),
    onMutate: () => cache.cancelQueries({ queryKey: KEY }),
    onSuccess: (data) => { cache.setQueryData(KEY, data); mySeatChanged(); },
  });
  const pool = useQuery({
    queryKey: ["galaxy-dialer", "pool"], refetchInterval: 120_000, staleTime: 60_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_owner_dialer_pool");
      if (error) throw new Error(error.message);
      return data as { live: boolean; counts: PoolCounts; counted_at: string | null } | null;
    },
  });
  const dues = useQuery({
    queryKey: OWNER_DUES_KEY, refetchInterval: 30_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_owner_dialer_billing");
      if (error) throw new Error(error.message);
      return data as OwnerDues;
    },
  });
  const [now, setNow] = useState(() => Date.now());
  // Sam 2026-12-10: 48 seats and no way to find one. Name or login, any part of it.
  const [find, setFind] = useState("");
  const [sort, setSort] = useState<ActivitySort>("calls_today");
  const [presence, setPresence] = useState<ActivityPresence>("all");
  // The smart pool line feeds every agent; switching it off takes a second tap.
  const [poolOffAsk, setPoolOffAsk] = useState(false);
  // Seats and leads fold away so the Live floor leads the menu; each remembers whether the owner left it open.
  const [open, setOpen] = useState<Record<string, boolean>>(() => readFold());
  const fold = (key: string) => (e: SyntheticEvent<HTMLDetailsElement>) => {
    const next = { ...open, [key]: e.currentTarget.open };
    if (next[key] === open[key]) return;
    setOpen(next);
    // empty-catch-allow:storage-blocked (private mode): the fold still works for this visit, nothing to report
    try { window.localStorage.setItem(FOLD_KEY, JSON.stringify(next)); } catch { /* private mode: still works for this visit */ }
  };
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  if (floor.isLoading) return <p className="gdm__note"><Loader2 className="mr-2 inline size-4 animate-spin" aria-hidden />Asking the dialer.</p>;
  if (!floor.data) {
    return (
      <div role="alert" className="gdm__note">
        The team list did not load. Nothing was changed.
        <button type="button" className="gdm__retry" onClick={() => void floor.refetch()}>Try again</button>
      </div>
    );
  }
  const data = floor.data;
  // GXPOOL is the smart pool line every agent dials from, not a state: it gets its own row, never a state tile.
  // Retired 12-10 14:20: the pool could only dial manual (every ring-out and voicemail reached the agent). It shows only
  // while dialer_pool.live is true, so nobody switches an empty line back on from here.
  const poolLine = pool.data?.live ? data.campaigns.find((c) => c.id === "GXPOOL") ?? null : null;
  const states = data.campaigns.filter((c) => c.id !== "GXTEST" && c.id !== "GXPOOL");
  const test = data.campaigns.find((c) => c.id === "GXTEST");
  const team = data.seats.filter((s) => s.can_switch);
  const others = data.seats.filter((s) => !s.can_switch);
  const needle = find.trim().toLowerCase();
  const roster = activityRows([...others, ...team], data.unseated_agents ?? []);
  const signedIn = liveFloor(data.seats, now, data.fresh);
  const signedInNow = new Set(signedIn.map((r) => r.seat.user_id));
  const callingToday = roster.filter((r) => activityValue(r, "calls_today") > 0).length;
  const longWaits = new Set(signedIn.filter((r) => r.group === "wait" && (r.since ?? 0) >= 60).map((r) => r.seat.user_id));
  const longPauses = new Set(signedIn.filter((r) => r.group === "paused" && liveNeedsLook(r)).map((r) => r.seat.user_id));
  const seatList = roster.filter((row) => {
    const { seat, name } = row;
    if (needle && !`${name} ${seat?.dialer_user ?? ""} ${seat?.states.join(" ") ?? ""}`.toLowerCase().includes(needle)) return false;
    if (presence === "all") return true;
    if (presence === "no-seat") return !seat;
    if (presence === "no-calls") return activityValue(row, "calls_today") === 0;
    if (presence === "wait-60") return Boolean(data.fresh && seat && longWaits.has(seat.user_id));
    if (presence === "pause-10") return Boolean(data.fresh && seat && longPauses.has(seat.user_id));
    return seat?.status === presence;
  }).sort((a, b) => activityValue(b, sort) - activityValue(a, sort)
    || byActivityToday(a.seat ?? {}, b.seat ?? {})
    || Number(signedInNow.has(b.key)) - Number(signedInNow.has(a.key))
    || activityValue(b, "apps_today") - activityValue(a, "apps_today") || a.name.localeCompare(b.name));
  const readySeats = data.fresh ? roster.filter((r) => r.seat?.status === "ready").length : null;
  const pausedSeats = data.fresh ? roster.filter((r) => r.seat?.status === "paused").length : null;
  const waiting = team.filter((s) => s.on && s.campaigns.length === 0 && !(poolLine && s.states.length > 0)).length;
  // One tile per state; inside it one chip per lead type. A state that is not split by type yet shows as one chip.
  const groups = new Map<string, FloorCampaign[]>();
  for (const c of states) { const st = parseCampaign(c.id).state ?? c.id; groups.set(st, [...(groups.get(st) ?? []), c]); }
  const loaded = Array.from(groups.entries())
    .map(([st, list]) => {
      const typed = list.filter((c) => parseCampaign(c.id).type);
      const rows = typed.length ? typed : list;
      return { st, rows, total: rows.reduce((n, c) => n + c.total, 0), dialable: rows.reduce((n, c) => n + (c.active ? c.dialable : 0), 0) };
    })
    .filter((g) => g.total > 0)
    .sort((x, y) => y.total - x.total);
  const isOn = (c: FloorCampaign) => (c.pending === true || c.pending === false ? c.pending === true : c.active);
  const flipState = (rows: FloorCampaign[], on: boolean) => { for (const c of rows) if (isOn(c) !== on) flip.mutate({ id: c.id, on }); };
  // While the pool is live the per-state lines are empty by design (their lists moved into GXPOOL), so they are not
  // "no leads yet"; the state tiles show the pool's own counts instead.
  const empty = poolLine ? [] : states.filter((c) => c.total === 0);
  const poolStates = poolLine
    ? Object.entries(pool.data?.counts ?? {})
        .filter(([st]) => /^[A-Z]{2}$/.test(st))
        .map(([st, by]) => ({ st, total: Object.values(by ?? {}).reduce((n, v) => n + (Number(v) || 0), 0) }))
        .filter((g) => g.total > 0)
        .sort((x, y) => y.total - x.total)
    : [];
  const onStates = loaded.filter((g) => g.rows.some(isOn));
  const poolOn = poolLine ? isOn(poolLine) : false;
  const totalLeads = (poolLine?.total ?? 0) + loaded.reduce((n, g) => n + g.total, 0);
  const readyNow = (poolOn ? poolLine?.dialable ?? 0 : 0) + loaded.reduce((n, g) => n + g.dialable, 0);

  return (
    <div className="gdm">
      {floor.isError ? <p role="alert" className="gdm__note">The last refresh did not reach the dialer; showing the numbers from before. <button type="button" className="gdm__retry" onClick={() => void floor.refetch()}>Try again</button></p> : null}
      <p className={data.fresh ? "gdm__age" : "gdm__age gdm__age--old"}>
        The dialer's own numbers, {countAge(data.taken_at, now)}.{data.fresh ? "" : " The dialer has not answered since, so these may be out of date."}
      </p>
      <ul className="gdm__stats" aria-label="The floor today">
        <li className={data.seats.some((s) => s.status === "incall") ? "is-live" : undefined}><b>{data.seats.filter((s) => s.status === "incall").length}</b><span>on a call</span></li>
        <li title="Outbound attempts since midnight Phoenix time, including no answers and voicemail">
          <b>{data.attempts?.dialed.toLocaleString("en-US") ?? "—"}</b><span>attempts today</span>
        </li>
        <li title="Veterans outbound attempts since midnight Phoenix time">
          <b>{data.attempts?.veterans.toLocaleString("en-US") ?? "—"}</b><span>Veterans attempts</span>
        </li>
        <li><b>{data.seats.reduce((n, s) => n + s.calls_today, 0).toLocaleString("en-US")}</b><span>calls handled by agents</span></li>
        <li><b>{data.seats.reduce((n, s) => n + (s.talks_today ?? 0), 0).toLocaleString("en-US")}</b><span>talks of 1 min+</span></li>
        <li className={data.seats.some((s) => (s.sales_today ?? 0) > 0) ? "is-live" : undefined}><b>{data.seats.reduce((n, s) => n + (s.sales_today ?? 0), 0)}</b><span>sales on the dialer</span></li>
      </ul>
      <VeteransPickupReport reports={data.pickup} waitsOverMinute={data.fresh ? longWaits.size : null} />
      <LiveFloor seats={data.seats} now={now} fresh={data.fresh} />
      {noRealLeads(data) ? (
        <p className="gdm__flag" role="status">
          <b>No real leads are loaded yet.</b> Every state list is empty, so only the test line can dial.
        </p>
      ) : null}

      <details className="gdm__fold" open={open.seats !== false} onToggle={fold("seats")} aria-labelledby="gdm-team">
        <summary><h3 id="gdm-team" className="gdm__h">Team activity<small>{callingToday} called today · {roster.length} agents · {readySeats ?? "—"} Ready · {pausedSeats ?? "—"} paused · {team.filter((s) => s.on).length} switchable seats on</small></h3></summary>
        <div className="gdm__activity-filters">
          <input type="search" className="gdm__find" value={find} onChange={(e) => setFind(e.target.value)}
            placeholder="Find an agent" aria-label="Find an agent" autoComplete="off" />
          <label>Rank by <select value={sort} onChange={(e) => setSort(e.target.value as ActivitySort)}>
            {Object.entries(activitySorts).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
          <label>Show <select value={presence} onChange={(e) => setPresence(e.target.value as ActivityPresence)}>
            {Object.entries(activityPresence).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select></label>
        </div>
        {seatList.length === 0 ? <p className="gdm__note">No agents match these filters.</p> : null}
        <p className="gdm__legend" aria-hidden>
          <span><i className="gdm__split--talk" />Talking</span><span><i className="gdm__split--wait" />Waiting for a call</span>
          <span><i className="gdm__split--dispo" />Outcome step</span><span><i className="gdm__split--pause" />Paused</span>
        </p>
        <ul className="gdm__rows">
          {seatList.map((row) => {
            const { seat } = row;
            if (!seat) return (
              <li key={row.key} className="gdm__row gdm__row--seat">
                <b className="gdm__name">{row.name}</b>
                <span className="gdm__fixed">{row.agent?.has_portal_login ? "Needs a dialer seat" : "Needs a portal login"}</span>
                <span className="gdm__today">{activityValue(row, "apps_today")} apps posted</span>
              </li>
            );
            const state = seatNow(seat, now, data.fresh);
            const busy = move.isPending && move.variables?.user === seat.user_id;
            const owed = seat.can_switch ? dues.data?.seats.find((d) => d.user_id === seat.user_id) : undefined;
            const owedText = owed ? ownerDuesText(owed) : null;
            return (
              <li key={seat.user_id} className="gdm__row gdm__row--seat">
                <div className="gdm__who">
                  <b className="gdm__name">{seat.mine ? `${seat.name} (you)` : seat.name}</b>
                  {/* The owner sets states on every seat, his own and always-on ones included; only On/Off stays limited to switchable seats. */}
                  <SeatStates seat={seat} counts={pool.data?.counts} saving={pick.isPending && pick.variables?.user === seat.user_id} onSave={(picked, types) => pick.mutateAsync({ user: seat.user_id, states: picked, types })} />
                  {seat.dialer_user ? <Link className="gdm__review" to={`/dashboard/recordings?view=team&seat=${encodeURIComponent(seat.dialer_user)}`} aria-label={`Review calls for ${seat.name}`}>Review calls</Link> : null}
                  {owedText ? <small className={`gdm__dues gdm__dues--${owedText.tone}`}>{owedText.text}</small> : null}
                </div>
                <span className={`gdm__state gdm__state--${state.tone}`}>{state.text}{data.fresh && longPauses.has(seat.user_id) ? " · 10 min+" : ""}</span>
                <SeatToday seat={seat} />
                {seat.can_switch ? (
                  <button
                    type="button" role="switch" aria-checked={seat.on} aria-label={`Dialer seat for ${seat.name}`}
                    className="gdm__switch" disabled={busy}
                    onClick={() => move.mutate({ user: seat.user_id, on: !seat.on })}
                  >
                    <i aria-hidden />{busy ? "Saving" : seat.on ? "On" : "Off"}
                  </button>
                ) : <span className="gdm__fixed">Always on</span>}
              </li>
            );
          })}
        </ul>
        {move.isError ? <p role="alert" className="gdm__note">That switch did not save. Nothing was changed.</p> : null}
        {pick.isError ? <p role="alert" className="gdm__note">Those states did not save: {pick.error.message}</p> : null}
        <p className="gdm__note">
          Switch a seat on and the dialer opens for that agent the moment one of their states has leads. They get an email with the steps then.
          The same switch turns their leads on or off in Lead Manager.
          Switching a seat back on clears a no-sale stop and covers an unpaid week.
          {waiting > 0 ? ` ${waiting} ${waiting === 1 ? "seat is" : "seats are"} on and waiting for leads.` : ""}
        </p>
      </details>

      <details className="gdm__fold" open={open.leads === true} onToggle={fold("leads")} aria-labelledby="gdm-leads">
        <summary><h3 id="gdm-leads" className="gdm__h">Leads by state<small>{totalLeads.toLocaleString("en-US")} loaded · {poolLine ? (poolOn ? "smart pool on" : "smart pool OFF") : `${onStates.length} states on`} · {readyNow.toLocaleString("en-US")} queued to ring right now</small></h3></summary>
        {poolLine ? (
          <div className={`gdm__pool${poolOn ? " is-on" : " is-off"}`}>
            <p>
              <b>Smart pool {poolOn ? "on" : "OFF"}</b>
              Every agent dials their own states and lead types from here. {poolLine.total.toLocaleString("en-US")} leads.
              {poolOn ? "" : " Nobody on the pool gets calls while it is off."}
            </p>
            <button
              type="button" role="switch" aria-checked={poolOn} disabled={flip.isPending && flip.variables?.id === "GXPOOL"}
              className={`gdm__switch${poolOffAsk ? " is-ask" : ""}`}
              onClick={() => {
                if (!poolOn) { setPoolOffAsk(false); flip.mutate({ id: "GXPOOL", on: true }); return; }
                if (poolOffAsk) { setPoolOffAsk(false); flip.mutate({ id: "GXPOOL", on: false }); } else setPoolOffAsk(true);
              }}
            >
              <i aria-hidden />{poolOn ? (poolOffAsk ? "Tap again: stop every agent" : "On") : "Off · tap to turn on"}
            </button>
          </div>
        ) : null}
        {poolStates.length ? (
          <ul className="gdm__tiles gdm__tiles--scroll" aria-label="Pool leads by state">
            {poolStates.map((g) => (
              <li key={g.st} className="gdm__tile is-on">
                <div className="gdm__tile-head"><i aria-hidden /><b>{g.st}</b><span className="gdm__tile-n">{g.total.toLocaleString("en-US")}</span><small>in the pool</small></div>
              </li>
            ))}
          </ul>
        ) : null}
        {loaded.length ? <ul className="gdm__tiles gdm__tiles--scroll">
          {loaded.map((g) => {
            const anyOn = g.rows.some(isOn);
            return (
              <li key={g.st} className={`gdm__tile${anyOn ? (g.dialable > 0 ? " is-live" : " is-on") : " is-off"}`}>
                <button type="button" role="switch" aria-checked={anyOn} className="gdm__tile-head" aria-label={`${campaignLabel(`GX${g.st}`)}: ${anyOn ? "on" : "off"}. Tap to switch every lead type ${anyOn ? "off" : "on"}`} onClick={() => flipState(g.rows, !anyOn)}>
                  <i aria-hidden /><b>{campaignLabel(`GX${g.st}`)}</b>
                  <span className="gdm__tile-n">{g.total.toLocaleString("en-US")}</span>
                  <small>{anyOn ? (g.dialable > 0 ? `${g.dialable.toLocaleString("en-US")} queued` : "on") : "off · tap to turn on"}</small>
                </button>
                {g.rows.length > 1 || parseCampaign(g.rows[0].id).type ? (
                  <div className="gdm__types">
                    {g.rows.map((c) => {
                      const on = isOn(c); const pending = c.pending === true || c.pending === false; const t = parseCampaign(c.id).type ?? "ALL";
                      return (
                        <button key={c.id} type="button" role="switch" aria-checked={on} disabled={flip.isPending && flip.variables?.id === c.id}
                          className={`gdm__type${on ? " is-on" : ""}${pending ? " is-pending" : ""}`} title={campaignStanding(c).text}
                          aria-label={`${campaignLabel(c.id)}: ${on ? "on" : "off"}. Tap to switch ${on ? "off" : "on"}`}
                          onClick={() => flip.mutate({ id: c.id, on: !on })}>
                          {LEAD_TYPES[t] ?? "All"} <b>{c.total.toLocaleString("en-US")}</b>
                        </button>
                      );
                    })}
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul> : null}
        {empty.length ? <p className="gdm__note">No leads yet: {empty.map((c) => campaignLabel(c.id).replace(/^Galaxy /, "")).join(", ")}.</p> : null}
        {test ? <p className="gdm__note">Test line: {test.total === 1 ? "on, one number, your own cell" : campaignStanding(test).text.toLowerCase()}.</p> : null}
        {flip.isError ? <p role="alert" className="gdm__note">That state did not switch: {flip.error.message}</p> : null}
        <p className="gdm__note">{poolLine
          ? "Who dials which states is set per seat above (Change). Saved states reach the dialer within 30 seconds."
          : "Tap a state to switch every lead type there on or off, or tap one lead type; the dialer takes it within a minute. \"Queued\" is the handful the dialer keeps ready to ring next; it refills from the loaded leads as agents dial."}</p>
      </details>

      <GalaxyDialerOwnerDues />
    </div>
  );
}
