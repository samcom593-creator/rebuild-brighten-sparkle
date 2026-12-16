import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw, Search, ToggleRight } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DialerLoginPanel } from "@/components/leads/DialerLoginPanel";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { FinePrint } from "@/components/ui/fine-print";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { formatTimeAgo } from "@/lib/dateUtils";
import { cn } from "@/lib/utils";
import "./lead-manager.css";

/**
 * Owner switchboard (2026-12-08): one row per person, a Dialer switch (their ReadyMode login) and a Leads switch
 * (whether they can see any lead on Galaxy). The dialer switch records the decision; a job on the office Mac makes
 * ReadyMode match it within about a minute, and switches off again any login someone restores by hand.
 * "On" is proven (2026-12-09): the same Mac signs in with every switched-on login's own password every 15 minutes and
 * gives it a new one when the old one stops working. The row shows the last result; "Test login" asks for one now.
 * "Inactive" (2026-12-09): one tap closes that person's dialer and hides their leads, and the same Mac tells Slack and
 * Discord "<First Last>'s dialer has been turned off for inactivity. Hop on to claim their seat." once the dialer is
 * really off. "Back on" undoes it.
 */
type RpcResult = PromiseLike<{ data: unknown; error: { message: string } | null }>;
const rpc = supabase.rpc.bind(supabase) as unknown as (fn: string, args?: Record<string, unknown>) => RpcResult;

export type AccessRow = {
  uid: number | null; login: string | null; kind: "Admin" | "Agent" | null; name: string; user_id: string | null;
  allowed: boolean | null; actual: "on" | "off" | "unknown" | null; actual_at: string | null; note: string | null;
  leads_paused: boolean | null; live_leads: number; last_call_at: string | null;
  signin_ok?: boolean | null; signin_checked_at?: string | null; signin_detail?: string | null; signin_testing?: boolean | null;
  signin_login?: string | null; has_password?: boolean | null;
  /** Their Galaxy Dialer seat, when they have one (merged in from galaxy_seat_board). */
  galaxy?: GalaxySeat;
};

/** A Galaxy Dialer seat (Sam 2026-12-10: "make sure the galaxy dialer is in lead manager so i can turn off inactivity"). */
export type GalaxySeat = {
  user_id: string; login: string; name: string; on: boolean; can_switch: boolean; inactive: boolean;
  states: number; on_call: boolean; leads_paused: boolean; live_leads: number;
};

/** A login that is off because the owner pressed Inactive, and whether the team has been told. */
export type InactiveRow = { uid: number; since: string; leads_hidden: boolean; slack: boolean; discord: boolean };

const KEY = ["access-switchboard"];
const INACTIVE_KEY = ["access-inactive"];
const GALAXY_KEY = ["galaxy-seat-board"];
/** The office Mac stops trying to post the message this long after the press. */
const TELL_WINDOW_MS = 30 * 60_000;
const stillTelling = (i: InactiveRow) => !(i.slack && i.discord) && Date.now() - Date.parse(i.since) < TELL_WINDOW_MS;
/** An agent login that is switched on: the only kind Inactive applies to. */
const canMarkInactive = (r: AccessRow) => r.uid !== null && r.kind === "Agent" && r.allowed === true && r.actual !== "unknown";

/** Whether Slack and Discord have the message yet. */
function toldLine(i: InactiveRow): string {
  if (i.slack && i.discord) return "Slack and Discord were told.";
  const missing = !i.slack && !i.discord ? "Slack or Discord" : i.slack ? "Discord" : "Slack";
  const done = i.slack ? "Slack was told. " : i.discord ? "Discord was told. " : "";
  if (!stillTelling(i)) return `${done}The message did not reach ${missing}.`;
  return done ? `${done}${missing} is next.` : "Slack and Discord are told as soon as the dialer is off, about a minute.";
}
/** The decision is saved but ReadyMode has not caught up yet. */
const isMoving = (r: AccessRow) => r.uid !== null && r.actual !== "unknown" && r.allowed !== (r.actual === "on");
const rowKey = (r: AccessRow) => (r.uid !== null ? `d${r.uid}` : `u${r.user_id}`);
/** An agent login that is on in ReadyMode: the only kind a sign-in test says anything about. */
const canTest = (r: AccessRow) => r.uid !== null && r.kind === "Agent" && r.allowed === true && r.actual === "on";

/** Whether the person can really sign in, from the last test with the password on their Home. */
function signinLine(r: AccessRow): { text: string; tone: string } | null {
  if (!canTest(r)) return null;
  if (r.signin_testing) return { text: "Testing this login now. About a minute.", tone: "text-muted-foreground" };
  if (!r.signin_checked_at) {
    return { text: r.has_password ? "Not tested yet. It is tested within a minute." : "Their password is being made. It shows on their Home within 5 minutes.", tone: "text-muted-foreground" };
  }
  const when = `checked ${formatTimeAgo(r.signin_checked_at)}`;
  if (r.signin_ok === true) return { text: `${r.signin_detail || "Signs in."} (${when})`, tone: "text-green-400" };
  if (r.signin_ok === false) return { text: `${r.signin_detail || "Does not sign in."} (${when})`, tone: "text-red-300" };
  return { text: `${r.signin_detail || "Could not be tested."} (${when})`, tone: "text-muted-foreground" };
}

function useAccessBoard() {
  const { isAdmin } = useAuth();
  return useQuery<AccessRow[]>({
    queryKey: KEY,
    enabled: isAdmin,
    queryFn: async () => {
      const { data, error } = await rpc("dialer_access_board");
      if (error) throw new Error(error.message);
      return (data as AccessRow[]) ?? [];
    },
    staleTime: 10_000,
    retry: false,
    refetchInterval: (query) => (query.state.status === "error" ? false : (query.state.data ?? []).some((r) => isMoving(r) || Boolean(r.signin_testing)) ? 8_000 : 60_000),
  });
}

/** Logins that are off for inactivity. An older database without this answers nothing, and the page works as before. */
function useInactiveBoard() {
  const { isAdmin } = useAuth();
  return useQuery<InactiveRow[]>({
    queryKey: INACTIVE_KEY,
    enabled: isAdmin,
    queryFn: async () => {
      const { data, error } = await rpc("dialer_inactive_board");
      return !error && Array.isArray(data) ? (data as InactiveRow[]) : [];
    },
    staleTime: 10_000,
    retry: false,
    refetchInterval: (query) => ((query.state.data ?? []).some(stillTelling) ? 8_000 : 60_000),
  });
}

/** Every Galaxy Dialer seat. An older database without the call answers nothing, and the page works as before. */
function useGalaxySeats() {
  const { isAdmin } = useAuth();
  return useQuery<GalaxySeat[]>({
    queryKey: GALAXY_KEY,
    enabled: isAdmin,
    queryFn: async () => {
      const { data, error } = await rpc("galaxy_seat_board");
      return !error && Array.isArray(data) ? (data as GalaxySeat[]) : [];
    },
    staleTime: 10_000,
    retry: false,
    refetchInterval: 30_000,
  });
}

/** Board rows with each person's Galaxy seat attached, plus a row for everyone who has only a Galaxy seat. */
export function withGalaxySeats(board: AccessRow[], seats: GalaxySeat[]): AccessRow[] {
  const byUser = new Map(seats.map((g) => [g.user_id, g]));
  const onBoard = new Set(board.map((r) => r.user_id).filter(Boolean));
  const rows = board.map((r) => (r.user_id && byUser.has(r.user_id) ? { ...r, galaxy: byUser.get(r.user_id) } : r));
  for (const g of seats) {
    if (onBoard.has(g.user_id)) continue;
    rows.push({
      uid: null, login: null, kind: null, name: g.name, user_id: g.user_id, allowed: null, actual: null, actual_at: null, note: null,
      leads_paused: g.leads_paused, live_leads: g.live_leads, last_call_at: null, galaxy: g,
    });
  }
  return rows;
}
/** The Galaxy Inactive button: a switchable seat that is on and was not already closed for inactivity. */
const canGalaxyInactive = (g?: GalaxySeat) => Boolean(g && g.can_switch && g.on && !g.inactive);

/** A person's state at a glance: green on, red off, red-orange when something needs a look. */
type RowState = "on" | "off" | "warn";
function rowState(r: AccessRow): RowState {
  if (isMoving(r) || r.signin_ok === false || r.actual === "unknown") return "warn";
  if (r.uid === null) return r.galaxy ? (r.galaxy.on ? "on" : "off") : r.leads_paused ? "off" : "on";
  return r.allowed ? "on" : "off";
}
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";

/** The short coloured tag next to a name: can this login really sign in. */
function signinPill(r: AccessRow): { text: string; tone: string } | null {
  if (!canTest(r) || isMoving(r)) return null;
  if (r.signin_testing) return { text: "Testing…", tone: "lm-pill--warn" };
  if (!r.signin_checked_at) return { text: "Not tested yet", tone: "lm-pill--quiet" };
  if (r.signin_ok === true) return { text: "Signs in", tone: "lm-pill--on" };
  if (r.signin_ok === false) return { text: "Login failing", tone: "lm-pill--off" };
  return { text: "Not tested", tone: "lm-pill--quiet" };
}

/** One line for the top of Lead Manager: how many are on, and the way in to the switches. Owner only. */
export function AccessSummary() {
  const q = useAccessBoard();
  const seats = useGalaxySeats();
  if (!q.data) return null;
  const galaxyOn = (seats.data ?? []).filter((g) => g.on).length;
  const logins = q.data.filter((r) => r.uid !== null && r.kind === "Agent");
  const on = logins.filter((r) => r.allowed).length;
  const off = logins.length - on;
  const leadsOff = new Set(q.data.filter((r) => r.leads_paused).map((r) => r.user_id)).size;
  return (
    <div className="lm-card flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3" data-testid="access-summary">
      <p className="sr-only">{on} agent login{on === 1 ? "" : "s"} on, {off} off. {leadsOff} {leadsOff === 1 ? "person has" : "people have"} leads switched off.</p>
      <div className="flex flex-wrap items-center gap-2" aria-hidden="true">
        <span className="text-sm font-semibold">Dialer</span>
        <span className="lm-pill lm-pill--on"><span className="lm-dot" />{on} on</span>
        <span className={cn("lm-pill", off ? "lm-pill--off" : "lm-pill--quiet")}>{off} off</span>
        {seats.data && seats.data.length > 0 && (
          <>
            <span className="ml-2 text-sm font-semibold">Galaxy</span>
            <span className="lm-pill lm-pill--on"><span className="lm-dot" />{galaxyOn} on</span>
          </>
        )}
        <span className="ml-2 text-sm font-semibold">Leads</span>
        <span className={cn("lm-pill", leadsOff ? "lm-pill--warn" : "lm-pill--on")}>{leadsOff ? `${leadsOff} hidden` : "all on"}</span>
      </div>
      <Button asChild className="min-h-11"><Link to="/dashboard/lead-manager?view=access"><ToggleRight className="mr-1.5 h-4 w-4" /> Dialer and lead switches</Link></Button>
    </div>
  );
}

type Show = "all" | "on" | "off" | "warn";

export function AccessSwitchboard({ initialFilter = "all" }: { initialFilter?: Show }) {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const q = useAccessBoard();
  const inactive = useInactiveBoard();
  const inactiveByUid = new Map((inactive.data ?? []).map((i) => [i.uid, i]));
  const seats = useGalaxySeats();
  const [busy, setBusy] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const [showOnly, setShowOnly] = useState<Show>(initialFilter);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const rows = withGalaxySeats(q.data ?? [], seats.data ?? []);
  const needle = find.trim().toLowerCase();
  const found = needle ? rows.filter((r) => `${r.name} ${r.login ?? ""}`.toLowerCase().includes(needle)) : rows;
  const activeFilter = needle ? "all" : showOnly;
  const shown = activeFilter === "all" ? found : found.filter((r) => rowState(r) === showOnly);
  const count = (s: RowState) => rows.filter((r) => rowState(r) === s).length;

  async function flip(r: AccessRow, key: string, patch: Partial<AccessRow>, call: () => RpcResult, said: string) {
    setBusy(key);
    const before = queryClient.getQueryData<AccessRow[]>(KEY);
    // Leads are per person: a person with two dialer logins has the same lead switch on both rows.
    const same = (x: AccessRow) => ("leads_paused" in patch ? x.user_id === r.user_id : rowKey(x) === rowKey(r));
    queryClient.setQueryData<AccessRow[]>(KEY, (old) => old?.map((x) => (same(x) ? { ...x, ...patch } : x)));
    try {
      const { error } = await call();
      if (error) throw new Error(error.message);
      toast.success(said);
    } catch (e) {
      queryClient.setQueryData(KEY, before);
      toast.error(e instanceof Error ? e.message : "That did not go through");
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: KEY });
      void queryClient.invalidateQueries({ queryKey: INACTIVE_KEY });
      void queryClient.invalidateQueries({ queryKey: ["lead-holders"] });
      void queryClient.invalidateQueries({ queryKey: GALAXY_KEY });
    }
  }
  // Galaxy Dialer seat: On/Off is the same switch as Team and leads on the dialer page; Inactive also hides their leads.
  async function flipSeat(r: AccessRow, key: string, call: () => RpcResult, said: string) {
    setBusy(key);
    try {
      const { error } = await call();
      if (error) throw new Error(error.message);
      toast.success(said);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not go through");
    } finally {
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: GALAXY_KEY });
      void queryClient.invalidateQueries({ queryKey: KEY });
      void queryClient.invalidateQueries({ queryKey: ["galaxy-dialer", "floor"] });
    }
  }
  const setGalaxy = (r: AccessRow, on: boolean) => flipSeat(r, `${rowKey(r)}:galaxy`,
    () => rpc("galaxy_owner_dialer_seat", { p_user_id: r.user_id, p_on: on }),
    on ? `${r.name}: Galaxy Dialer seat is on. They can dial within a minute.` : `${r.name}: Galaxy Dialer seat is off.`);
  const galaxyInactive = (r: AccessRow) => flipSeat(r, `${rowKey(r)}:ginactive`,
    () => rpc("galaxy_seat_inactive", { p_user_id: r.user_id, p_inactive: true }),
    `${r.name}: Galaxy Dialer seat closed for inactivity and their leads are hidden.`);
  const galaxyBackOn = (r: AccessRow) => flipSeat(r, `${rowKey(r)}:gactive`,
    () => rpc("galaxy_seat_inactive", { p_user_id: r.user_id, p_inactive: false }),
    `${r.name}: Galaxy Dialer seat is back on.`);
  const setDialer = (r: AccessRow, on: boolean) => flip(r, `${rowKey(r)}:dialer`, { allowed: on, note: null },
    () => rpc("dialer_access_set", { p_uid: r.uid, p_on: on }),
    on ? `${r.name}: dialer login is turning on. It takes about a minute.` : `${r.name}: dialer login is turning off. It takes about a minute.`);
  const testLogin = (r: AccessRow) => flip(r, `${rowKey(r)}:test`, { signin_testing: true },
    () => rpc("dialer_access_check", { p_uid: r.uid }),
    `${r.name}: testing the login now. If the password is not working it gets a new one. About a minute.`);
  const setLeads = (r: AccessRow, on: boolean) => flip(r, `${rowKey(r)}:leads`, { leads_paused: !on },
    () => rpc("lead_view_pause_set", { p_user: r.user_id, p_on: !on }),
    on ? `${r.name} can see their leads again.` : `${r.name} cannot see any leads until you switch them back on.`);

  // One tap: the dialer login goes off and, when the login belongs to someone on Galaxy, their leads are hidden.
  const markInactive = (r: AccessRow) => flip(r, `${rowKey(r)}:inactive`,
    { allowed: false, note: "Off for inactivity", ...(r.user_id ? { leads_paused: true } : {}) },
    () => rpc("dialer_access_inactive", { p_uid: r.uid }),
    `${r.name}: dialer${r.galaxy?.on ? ", Galaxy Dialer seat" : ""} ${r.user_id ? "and leads are" : "is"} closing. Slack and Discord are told as soon as the dialer is off, about a minute.`);
  const backOn = (r: AccessRow, i: InactiveRow) => flip(r, `${rowKey(r)}:active`,
    { allowed: true, note: null, ...(i.leads_hidden && r.user_id ? { leads_paused: false } : {}) },
    () => rpc("dialer_access_active", { p_uid: r.uid }),
    `${r.name}: dialer is turning back on${i.leads_hidden ? " and their leads are back" : ""}. It takes about a minute.`);

  const renderRow = (r: AccessRow) => {
    const moving = isMoving(r);
    const off = r.uid !== null && r.allowed === false ? inactiveByUid.get(r.uid) : undefined;
    const g = r.galaxy;
    // ReadyMode Inactive closes the Galaxy seat too; people with only a Galaxy seat (or a ReadyMode login already off) use the Galaxy one.
    const galaxyOff = !off && g?.inactive ? g : undefined;
    const showGalaxyInactive = !canMarkInactive(r) && canGalaxyInactive(g);
    const signin = moving ? null : signinLine(r);
    const pill = signinPill(r);
    const failing = r.signin_ok === false && canTest(r);
    const meta = [
      r.uid !== null ? (r.last_call_at ? `called ${formatTimeAgo(r.last_call_at)}` : "no calls in 30 days") : null,
      r.live_leads > 0 ? `${r.live_leads.toLocaleString()} lead${r.live_leads === 1 ? "" : "s"}` : null,
      g ? (g.on_call ? "on a Galaxy call now" : `Galaxy: ${g.states ? `${g.states} state${g.states === 1 ? "" : "s"}` : "no states picked"}`) : null,
    ].filter(Boolean).join(" · ");
    const hasDetails = Boolean((r.login && r.login.toLowerCase() !== r.name.toLowerCase()) || (signin && !failing)
      || (r.note && !off) || (r.uid !== null && !r.user_id) || (canTest(r) && r.signin_login));
    return (
      <div key={rowKey(r)} className="lm-row" data-state={rowState(r)} data-testid="access-row">
        <span className="lm-avatar" aria-hidden="true">{initials(r.name)}</span>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate font-semibold">{r.name}</span>
            {r.kind === "Admin" && <Badge variant="outline">Admin login</Badge>}
            {pill && <span className={cn("lm-pill", pill.tone)}><span className="lm-dot" />{pill.text}</span>}
            {(off || galaxyOff) && <span className="lm-pill lm-pill--off">Inactive</span>}
          </div>
          {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
          {failing && signin && <p className="text-xs text-red-300" data-testid="signin-line">{signin.text}</p>}
          {off && <p className="text-xs text-red-300" data-testid="inactive-line">Turned off for inactivity {formatTimeAgo(off.since)}. {toldLine(off)}</p>}
          {galaxyOff && <p className="text-xs text-red-300" data-testid="galaxy-inactive-line">Galaxy Dialer seat off for inactivity.</p>}
          {hasDetails && (
            <details className="lm-details">
              <summary>Details</summary>
              <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">
                {r.login && r.login.toLowerCase() !== r.name.toLowerCase() && <p>ReadyMode login “{r.login}”</p>}
                {canTest(r) && r.signin_login && <p>signs in as “{r.signin_login}”</p>}
                {r.uid !== null && !r.user_id && <p>No Galaxy account matched to this login.</p>}
                {signin && !failing && <p className={signin.tone} data-testid="signin-line">{signin.text}</p>}
                {r.note && !off && <p className="text-orange-300">{r.note}</p>}
              </div>
            </details>
          )}
        </div>
        <div className="lm-row__controls">
          {r.uid === null && r.user_id && <DialerLoginPanel userId={r.user_id} compact />}
          {canTest(r) && !moving && (
            <Button type="button" variant="ghost" size="sm" className="min-h-11" disabled={busy !== null || Boolean(r.signin_testing)}
              data-testid="test-login" aria-label={`Test the dialer login for ${r.name}`} onClick={() => void testLogin(r)}>
              <RefreshCw className={cn("mr-1.5 h-3.5 w-3.5", r.signin_testing && "animate-spin")} />{r.signin_testing ? "Testing…" : "Test login"}
            </Button>
          )}
          {off && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 border-green-500/60 text-green-400 hover:text-green-300" disabled={busy !== null}
              data-testid="back-on" aria-label={`Bring ${r.name} back on`} onClick={() => void backOn(r, off)}>
              Back on
            </Button>
          )}
          {galaxyOff && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 border-green-500/60 text-green-400 hover:text-green-300" disabled={busy !== null}
              data-testid="galaxy-back-on" aria-label={`Bring ${r.name}'s Galaxy Dialer seat back on`} onClick={() => void galaxyBackOn(r)}>
              Back on
            </Button>
          )}
          {showGalaxyInactive && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 border-primary/50 text-primary hover:text-primary" disabled={busy !== null || Boolean(g?.on_call)}
              title={g?.on_call ? "On a call now. Try again when it ends." : undefined}
              data-testid="galaxy-inactive" aria-label={`Turn ${r.name}'s Galaxy Dialer seat off for inactivity`} onClick={() => void galaxyInactive(r)}>
              Inactive
            </Button>
          )}
          {canMarkInactive(r) && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 border-primary/50 text-primary hover:text-primary" disabled={busy !== null}
              data-testid="mark-inactive" aria-label={`Turn ${r.name} off for inactivity`} onClick={() => void markInactive(r)}>
              Inactive
            </Button>
          )}
          {r.uid !== null && (
            <label className="lm-toggle">
              <span className="w-20 text-right">
                <span className="block">Dialer</span>
                <span className={cn("block text-xs font-medium", moving ? "text-orange-300" : r.allowed ? "text-green-400" : "text-red-300")}>
                  {moving ? (r.allowed ? "Turning on…" : "Turning off…") : r.actual === "unknown" ? "Login is gone" : r.allowed ? "On" : "Off"}
                </span>
              </span>
              <Switch checked={Boolean(r.allowed)} disabled={busy !== null || r.actual === "unknown"} data-testid="dialer-switch"
                aria-label={`Dialer login for ${r.name}`} onCheckedChange={(on) => void setDialer(r, on)} />
            </label>
          )}
          {g && (
            <label className="lm-toggle">
              <span className="w-20 text-right">
                <span className="block">Galaxy</span>
                <span className={cn("block text-xs font-medium", g.on ? "text-green-400" : "text-red-300")}>{!g.can_switch ? "Always on" : g.on ? "On" : "Off"}</span>
              </span>
              <Switch checked={g.on} disabled={busy !== null || !g.can_switch} data-testid="galaxy-switch"
                aria-label={`Galaxy Dialer seat for ${r.name}`} onCheckedChange={(on) => void setGalaxy(r, on)} />
            </label>
          )}
          {r.user_id && (
            <label className="lm-toggle">
              <span className="w-14 text-right">
                <span className="block">Leads</span>
                <span className={cn("block text-xs font-medium", r.leads_paused ? "text-red-300" : "text-green-400")}>{r.leads_paused ? "Hidden" : "On"}</span>
              </span>
              <Switch checked={!r.leads_paused} disabled={busy !== null} data-testid="leads-switch"
                aria-label={`Leads for ${r.name}`} onCheckedChange={(on) => void setLeads(r, on)} />
            </label>
          )}
        </div>
      </div>
    );
  };

  if (!isAdmin || q.isError) {
    return <p className="text-sm text-muted-foreground" data-testid="access-owner-only">Only the owner can use these switches.</p>;
  }

  const groups: { title: string; rows: AccessRow[] }[] = [
    { title: "Needs a look", rows: shown.filter((r) => r.uid !== null && rowState(r) === "warn") },
    { title: "On the dialer", rows: shown.filter((r) => r.uid !== null && rowState(r) === "on") },
    { title: "Dialer off", rows: shown.filter((r) => r.uid !== null && rowState(r) === "off") },
    { title: "Galaxy Dialer only", rows: shown.filter((r) => r.uid === null && r.galaxy) },
    { title: "Holding leads, no dialer login", rows: shown.filter((r) => r.uid === null && !r.galaxy) },
  ];
  const stats: { key: Show; label: string; n: number; }[] = [
    { key: "all", label: "Everyone", n: rows.length },
    { key: "on", label: "On", n: count("on") },
    { key: "off", label: "Off", n: count("off") },
    { key: "warn", label: "Needs a look", n: count("warn") },
  ];
  return (
    <Card className="lm-card" data-testid="access-switchboard">
      <CardContent className="space-y-4 p-3 sm:p-4">
        {q.isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input type="search" value={find} onChange={(e) => { setFind(e.target.value); setExpandedGroups(new Set()); }} placeholder="Find anyone…" aria-label="Find a person" className="h-11 pl-9" />
              </div>
              <div className="lm-view-nav lm-view-nav--secondary" role="group" aria-label="Access filter">
                {[...stats].reverse().map((s) => (
                  <button key={s.key} type="button" aria-pressed={activeFilter === s.key}
                    onClick={() => { setFind(""); setShowOnly(s.key); setExpandedGroups(new Set()); }} data-testid={`access-show-${s.key}`}>
                    {s.label} <small>{s.n}</small>
                  </button>
                ))}
              </div>
            </div>
            {shown.length === 0 && <p className="text-sm text-muted-foreground">{needle ? "Nobody by that name." : activeFilter === "warn" ? "No access issues to review." : "Nobody here."}</p>}
            {groups.filter((g) => g.rows.length > 0).map((g) => (
              <section key={g.title} className="space-y-2" aria-label={g.title}>
                <h3 className="flex items-center gap-2 pt-1 text-sm font-semibold">
                  {g.title}<span className="lm-pill lm-pill--quiet">{g.rows.length}</span>
                </h3>
                {(expandedGroups.has(g.title) ? g.rows : g.rows.slice(0, 10)).map(renderRow)}
                {g.rows.length > 10 && !expandedGroups.has(g.title) && (
                  <Button type="button" variant="outline" className="min-h-11"
                    onClick={() => setExpandedGroups((prev) => new Set(prev).add(g.title))}>
                    Show {g.rows.length - 10} more
                  </Button>
                )}
              </section>
            ))}
            <FinePrint label="How these switches work">
              <ul className="list-disc space-y-1 pl-4">
                <li>Dialer off: they cannot sign in to ReadyMode and anyone signed in is signed out. About a minute.</li>
                <li>Leads off: every lead is hidden from them on Galaxy until you switch it back. Nothing is taken away.</li>
                <li>A new dialer login starts off. A login turned back on inside ReadyMode is switched off again.</li>
                <li>On is proven: every 15 minutes each switched-on login signs in with the password on their Home. If it fails it gets a new one and you get a push. Test login checks one now.</li>
                <li>Inactive closes their dialer and hides their leads in one tap, and tells Slack and Discord the seat is open. Back on undoes it.</li>
                <li>Galaxy: their Galaxy Dialer seat, the same switch as Team and leads on the dialer page. Inactive closes it too. Nobody is cut off mid-call: Inactive waits until the call ends.</li>
              </ul>
            </FinePrint>
          </>
        )}
      </CardContent>
    </Card>
  );
}
