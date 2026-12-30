import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Search } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { FinePrint } from "@/components/ui/fine-print";
import { GALAXY_SEATS_KEY, ownerRpc, useGalaxySeats, type GalaxySeat } from "@/components/leads/galaxySeats";
import { useAuth } from "@/hooks/useAuth";
import { formatTimeAgo } from "@/lib/dateUtils";
import { cn } from "@/lib/utils";
import "./lead-manager.css";

/**
 * Owner switchboard (2026-12-08): one row per person, a Dialer switch (their Galaxy Dialer seat) and a Leads switch
 * (whether they can see any lead on Galaxy).
 * "Inactive" (2026-12-09): one tap closes that person's dialer and hides their leads. For someone who also had a login
 * on the old dialer, the office Mac then tells Slack and Discord "<First Last>'s dialer has been turned off for
 * inactivity. Hop on to claim their seat." "Back on" undoes it.
 * ReadyMode closed 2026-12-10. Its on/off switch, login test and "create login" are gone from here: they wrote a
 * decision nothing could carry out, and the page went on counting its logins as "on".
 */
type RpcResult = ReturnType<typeof ownerRpc>;
const rpc = ownerRpc;

/** One row of dialer_access_board: an old dialer login (uid set), or a person who holds leads (uid null). */
export type AccessRow = {
  uid: number | null; kind: "Admin" | "Agent" | null; name: string; user_id: string | null;
  allowed: boolean | null; note: string | null; leads_paused: boolean | null; live_leads: number; last_call_at: string | null;
};
/** A person on the page, with their Galaxy Dialer seat when they have one. */
export type AccessPerson = AccessRow & { user_id: string; galaxy?: GalaxySeat };

/** Someone who is off because the owner pressed Inactive, and whether the team has been told. */
export type InactiveRow = { uid: number; since: string; leads_hidden: boolean; slack: boolean; discord: boolean };

const KEY = ["access-switchboard"];
const INACTIVE_KEY = ["access-inactive"];
/** The office Mac stops trying to post the message this long after the press. */
const TELL_WINDOW_MS = 30 * 60_000;
const stillTelling = (i: InactiveRow) => !(i.slack && i.discord) && Date.now() - Date.parse(i.since) < TELL_WINDOW_MS;

/** Whether Slack and Discord have the message yet. */
function toldLine(i: InactiveRow): string {
  if (i.slack && i.discord) return "Slack and Discord were told.";
  const missing = !i.slack && !i.discord ? "Slack or Discord" : i.slack ? "Discord" : "Slack";
  const done = i.slack ? "Slack was told. " : i.discord ? "Discord was told. " : "";
  if (!stillTelling(i)) return `${done}The message did not reach ${missing}.`;
  return done ? `${done}${missing} is next.` : "Slack and Discord are told in about a minute.";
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
    refetchOnWindowFocus: "always", // the dialer page's switch moves this too
    retry: false,
    refetchInterval: (query) => (query.state.status === "error" && !query.state.data ? false : 60_000),
  });
}

/** People who are off for inactivity. An older database without this answers nothing, and the page works as before. */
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

/** Which of a person's old logins their row speaks for: one that can be marked Inactive, then one that already is. */
const loginRank = (r: AccessRow) => (r.allowed ? 2 : r.note === "Off for inactivity" ? 1 : 0);
/** One row per person. An old login with no Galaxy account has nothing left to switch, so it is dropped. */
export function accessPeople(board: AccessRow[], seats: GalaxySeat[]): AccessPerson[] {
  const seatOf = new Map(seats.map((g) => [g.user_id, g]));
  const people = new Map<string, AccessPerson>();
  for (const r of board) {
    if (!r.user_id) continue;
    const held = people.get(r.user_id);
    if (held && loginRank(held) >= loginRank(r)) continue;
    people.set(r.user_id, { ...r, user_id: r.user_id, galaxy: seatOf.get(r.user_id) });
  }
  for (const g of seats) {
    if (people.has(g.user_id)) continue;
    people.set(g.user_id, {
      uid: null, kind: null, name: g.name, user_id: g.user_id, allowed: null, note: null,
      leads_paused: g.leads_paused, live_leads: g.live_leads, last_call_at: null, galaxy: g,
    });
  }
  return [...people.values()].filter((r) => r.galaxy || r.live_leads > 0 || r.leads_paused);
}

/** Inactive that also tells Slack and Discord. The owner uses it on people whose seat is already off too, to hide their leads. */
const canMarkInactive = (r: AccessPerson) => r.uid !== null && r.kind === "Agent" && r.allowed === true;
/** Inactive on the seat alone. */
const canGalaxyInactive = (g?: GalaxySeat) => Boolean(g && g.can_switch && g.on && !g.inactive);

/** Where a person stands: their seat is on, it is off, or they have none. */
type RowState = "on" | "off" | "none";
const rowState = (r: AccessPerson): RowState => (!r.galaxy ? "none" : r.galaxy.on ? "on" : "off");
const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";

type Show = "all" | "on" | "off";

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
  const rows = accessPeople(q.data ?? [], seats.data ?? []);
  const needle = find.trim().toLowerCase();
  const found = needle ? rows.filter((r) => `${r.name} ${r.galaxy?.login ?? ""}`.toLowerCase().includes(needle)) : rows;
  const activeFilter = needle ? "all" : showOnly;
  const shown = activeFilter === "all" ? found : found.filter((r) => rowState(r) === activeFilter);
  const count = (s: RowState) => rows.filter((r) => rowState(r) === s).length;

  async function run(key: string, call: () => RpcResult, said: string) {
    setBusy(key);
    try {
      const { error } = await call();
      if (error) throw new Error(error.message);
      toast.success(said);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "That did not go through");
    } finally {
      // Wait for the new truth before the switches unlock, so a row never flashes back to its old position.
      await Promise.all([KEY, INACTIVE_KEY, GALAXY_SEATS_KEY].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
      setBusy(null);
      void queryClient.invalidateQueries({ queryKey: ["lead-holders"] });
      void queryClient.invalidateQueries({ queryKey: ["galaxy-dialer", "floor"] });
    }
  }
  // The same switch as Team and leads on the dialer page. It moves their leads with it (Sam 2026-12-28).
  const setSeat = (r: AccessPerson, on: boolean) => run(`${r.user_id}:seat`,
    () => rpc("galaxy_owner_dialer_seat", { p_user_id: r.user_id, p_on: on }),
    on ? `${r.name}: dialer seat is on and their leads are on. They can dial within a minute.` : `${r.name}: dialer seat is off and their leads are hidden.`);
  const setLeads = (r: AccessPerson, on: boolean) => run(`${r.user_id}:leads`,
    () => rpc("lead_view_pause_set", { p_user: r.user_id, p_on: !on }),
    on ? `${r.name} can see their leads again.` : `${r.name} cannot see any leads until you switch them back on.`);
  const markInactive = (r: AccessPerson) => run(`${r.user_id}:inactive`,
    () => rpc("dialer_access_inactive", { p_uid: r.uid }),
    `${r.name} is marked inactive: dialer seat off, leads hidden. Slack and Discord are told in about a minute.`);
  const backOn = (r: AccessPerson, i: InactiveRow) => run(`${r.user_id}:active`,
    () => rpc("dialer_access_active", { p_uid: r.uid }),
    `${r.name} is no longer marked inactive${i.leads_hidden ? " and their leads are back" : ""}.`);
  const galaxyInactive = (r: AccessPerson) => run(`${r.user_id}:ginactive`,
    () => rpc("galaxy_seat_inactive", { p_user_id: r.user_id, p_inactive: true }),
    `${r.name}: dialer seat closed for inactivity and their leads are hidden.`);
  const galaxyBackOn = (r: AccessPerson) => run(`${r.user_id}:gactive`,
    () => rpc("galaxy_seat_inactive", { p_user_id: r.user_id, p_inactive: false }),
    `${r.name}: dialer seat is back on.`);

  const renderRow = (r: AccessPerson) => {
    const g = r.galaxy;
    // Marked inactive, and the seat was not switched back on by hand since.
    const off = r.uid !== null && r.allowed === false && !g?.on ? inactiveByUid.get(r.uid) : undefined;
    const galaxyOff = !off && g?.inactive ? g : undefined;
    const tellsTeam = canMarkInactive(r);
    const meta = [
      g?.on_call ? "on a call now" : r.last_call_at ? `called ${formatTimeAgo(r.last_call_at)}` : null,
      r.live_leads > 0 ? `${r.live_leads.toLocaleString()} lead${r.live_leads === 1 ? "" : "s"}` : null,
      g ? (g.states ? `${g.states} state${g.states === 1 ? "" : "s"}` : "no states picked") : null,
    ].filter(Boolean).join(" · ");
    return (
      <div key={r.user_id} className="lm-row" data-state={rowState(r) === "on" ? "on" : "off"} data-testid="access-row">
        <span className="lm-avatar" aria-hidden="true">{initials(r.name)}</span>
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate font-semibold">{r.name}</span>
            {(off || galaxyOff) && <span className="lm-pill lm-pill--off">Inactive</span>}
          </div>
          {meta && <p className="text-xs text-muted-foreground">{meta}</p>}
          {off && <p className="text-xs text-red-300" data-testid="inactive-line">Turned off for inactivity {formatTimeAgo(off.since)}. {toldLine(off)}</p>}
          {galaxyOff && <p className="text-xs text-red-300" data-testid="galaxy-inactive-line">Dialer seat off for inactivity.</p>}
        </div>
        <div className="lm-row__controls">
          {off && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 border-green-500/60 text-green-400 hover:text-green-300" disabled={busy !== null}
              data-testid="back-on" aria-label={`Bring ${r.name} back on`} onClick={() => void backOn(r, off)}>
              Back on
            </Button>
          )}
          {galaxyOff && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 border-green-500/60 text-green-400 hover:text-green-300" disabled={busy !== null}
              data-testid="galaxy-back-on" aria-label={`Bring ${r.name}'s dialer seat back on`} onClick={() => void galaxyBackOn(r)}>
              Back on
            </Button>
          )}
          {(tellsTeam || canGalaxyInactive(g)) && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 border-primary/50 text-primary hover:text-primary" disabled={busy !== null || Boolean(g?.on_call)}
              title={g?.on_call ? "On a call now. Try again when it ends." : undefined}
              data-testid={tellsTeam ? "mark-inactive" : "galaxy-inactive"} aria-label={`Turn ${r.name} off for inactivity`}
              onClick={() => void (tellsTeam ? markInactive(r) : galaxyInactive(r))}>
              Inactive
            </Button>
          )}
          {g && (
            <label className="lm-toggle">
              <span className="w-20 text-right">
                <span className="block">Dialer</span>
                <span className={cn("block text-xs font-medium", g.on ? "text-green-400" : "text-red-300")}>{!g.can_switch ? "Always on" : g.on ? "On" : "Off"}</span>
              </span>
              <Switch checked={g.on} disabled={busy !== null || !g.can_switch} data-testid="galaxy-switch"
                aria-label={`Dialer seat for ${r.name}`} onCheckedChange={(on) => void setSeat(r, on)} />
            </label>
          )}
          <label className="lm-toggle">
            <span className="w-14 text-right">
              <span className="block">Leads</span>
              <span className={cn("block text-xs font-medium", r.leads_paused ? "text-red-300" : "text-green-400")}>{r.leads_paused ? "Hidden" : "On"}</span>
            </span>
            <Switch checked={!r.leads_paused} disabled={busy !== null} data-testid="leads-switch"
              aria-label={`Leads for ${r.name}`} onCheckedChange={(on) => void setLeads(r, on)} />
          </label>
        </div>
      </div>
    );
  };

  const failure = (q.error ?? seats.error) as Error | null;
  if (!isAdmin || (failure && /owner only/i.test(failure.message))) {
    return <p className="text-sm text-muted-foreground" data-testid="access-owner-only">Only the owner can use these switches.</p>;
  }
  if (failure && (!q.data || !seats.data)) {
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm text-muted-foreground" role="alert" data-testid="access-load-failed">
        <span>The switches did not load.</span>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => { void q.refetch(); void seats.refetch(); }}>Try again</Button>
      </div>
    );
  }

  const groups: { title: string; rows: AccessPerson[] }[] = [
    { title: "On the dialer", rows: shown.filter((r) => rowState(r) === "on") },
    { title: "Dialer off", rows: shown.filter((r) => rowState(r) === "off") },
    { title: "Holding leads, no dialer seat", rows: shown.filter((r) => rowState(r) === "none") },
  ];
  const stats: { key: Show; label: string; n: number; }[] = [
    { key: "on", label: "On", n: count("on") },
    { key: "off", label: "Off", n: count("off") },
    { key: "all", label: "Everyone", n: rows.length },
  ];
  return (
    <Card className="lm-card" data-testid="access-switchboard">
      <CardContent className="space-y-4 p-3 sm:p-4">
        {q.isPending || seats.isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input type="search" value={find} onChange={(e) => { setFind(e.target.value); setExpandedGroups(new Set()); }} placeholder="Find anyone…" aria-label="Find a person" className="h-11 pl-9" />
              </div>
              <div className="lm-view-nav lm-view-nav--secondary" role="group" aria-label="Access filter">
                {stats.map((s) => (
                  <button key={s.key} type="button" aria-pressed={activeFilter === s.key}
                    onClick={() => { setFind(""); setShowOnly(s.key); setExpandedGroups(new Set()); }} data-testid={`access-show-${s.key}`}>
                    {s.label} <small>{s.n}</small>
                  </button>
                ))}
              </div>
            </div>
            {shown.length === 0 && <p className="text-sm text-muted-foreground">{needle ? "Nobody by that name." : activeFilter === "on" ? "Nobody's dialer seat is on." : "Nobody here."}</p>}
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
                <li>Dialer: their Galaxy Dialer seat, the same switch as Team and leads on the dialer page. It turns their leads on or off with it. New seats start off.</li>
                <li>Leads: moves their leads alone. Off means every lead is hidden from them on Galaxy until you switch it back. Nothing is taken away.</li>
                <li>Inactive closes their seat and hides their leads in one tap. It waits until a live call ends. Back on undoes it.</li>
                <li>Slack and Discord hear about Inactive only for people who also had a login on the old dialer.</li>
              </ul>
            </FinePrint>
          </>
        )}
      </CardContent>
    </Card>
  );
}
