import { useState } from "react";
import { Link } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { EyeOff, Phone, ToggleRight } from "lucide-react";
import { toast } from "sonner";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { formatTimeAgo } from "@/lib/dateUtils";
import { cn } from "@/lib/utils";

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
};

/** A login that is off because the owner pressed Inactive, and whether the team has been told. */
export type InactiveRow = { uid: number; since: string; leads_hidden: boolean; slack: boolean; discord: boolean };

const KEY = ["access-switchboard"];
const INACTIVE_KEY = ["access-inactive"];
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

/** One line for the top of Lead Manager: how many are on, and the way in to the switches. Owner only. */
export function AccessSummary() {
  const q = useAccessBoard();
  if (!q.data) return null;
  const logins = q.data.filter((r) => r.uid !== null && r.kind === "Agent");
  const on = logins.filter((r) => r.allowed).length;
  const leadsOff = new Set(q.data.filter((r) => r.leads_paused).map((r) => r.user_id)).size;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border/50 px-3 py-2.5" data-testid="access-summary">
      <p className="text-sm">
        <span className="font-medium">Dialer:</span> {on} agent login{on === 1 ? "" : "s"} on, {logins.length - on} off.{" "}
        <span className="font-medium">Leads:</span> {leadsOff === 0 ? "nobody is switched off." : `${leadsOff} ${leadsOff === 1 ? "person" : "people"} switched off.`}
      </p>
      <Button asChild className="min-h-11"><Link to="/dashboard/lead-manager?view=access"><ToggleRight className="mr-1.5 h-4 w-4" /> Dialer and lead switches</Link></Button>
    </div>
  );
}

export function AccessSwitchboard() {
  const { isAdmin } = useAuth();
  const queryClient = useQueryClient();
  const q = useAccessBoard();
  const inactive = useInactiveBoard();
  const inactiveByUid = new Map((inactive.data ?? []).map((i) => [i.uid, i]));
  const [busy, setBusy] = useState<string | null>(null);
  const [find, setFind] = useState("");
  const rows = q.data ?? [];
  const needle = find.trim().toLowerCase();
  const shown = needle ? rows.filter((r) => `${r.name} ${r.login ?? ""}`.toLowerCase().includes(needle)) : rows;
  const dialerRows = shown.filter((r) => r.uid !== null);
  const leadOnly = shown.filter((r) => r.uid === null);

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
    }
  }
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
    `${r.name}: dialer ${r.user_id ? "and leads are" : "is"} closing. Slack and Discord are told as soon as the dialer is off, about a minute.`);
  const backOn = (r: AccessRow, i: InactiveRow) => flip(r, `${rowKey(r)}:active`,
    { allowed: true, note: null, ...(i.leads_hidden && r.user_id ? { leads_paused: false } : {}) },
    () => rpc("dialer_access_active", { p_uid: r.uid }),
    `${r.name}: dialer is turning back on${i.leads_hidden ? " and their leads are back" : ""}. It takes about a minute.`);

  const renderRow = (r: AccessRow) => {
    const moving = isMoving(r);
    const off = r.uid !== null && r.allowed === false ? inactiveByUid.get(r.uid) : undefined;
    const signin = moving ? null : signinLine(r);
    return (
      <div key={rowKey(r)} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-border/50 px-3 py-2.5" data-testid="access-row">
        <div className="min-w-0 flex-1 basis-56 space-y-0.5">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-sm font-medium">{r.name}</span>
            {r.login && r.login.toLowerCase() !== r.name.toLowerCase() && <span className="text-xs text-muted-foreground">login “{r.login}”</span>}
            {r.kind === "Admin" && <Badge variant="outline">Admin login</Badge>}
          </div>
          <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
            {r.uid !== null && <span>{r.last_call_at ? `last dialer call ${formatTimeAgo(r.last_call_at)}` : "no dialer call in 30 days"}</span>}
            {r.live_leads > 0 && <span>holds {r.live_leads.toLocaleString()} lead{r.live_leads === 1 ? "" : "s"}</span>}
            {r.uid !== null && !r.user_id && <span>no Galaxy account matched to this login</span>}
            {canTest(r) && r.signin_login && <span>signs in as “{r.signin_login}”</span>}
          </div>
          {signin && <p className={cn("text-xs", signin.tone)} data-testid="signin-line">{signin.text}</p>}
          {off && <p className="text-xs text-red-300" data-testid="inactive-line">Turned off for inactivity {formatTimeAgo(off.since)}. {toldLine(off)}</p>}
          {r.note && !off && <p className="text-xs text-amber-400">{r.note}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {canTest(r) && !moving && (
            <Button type="button" variant="outline" size="sm" className="min-h-11" disabled={busy !== null || Boolean(r.signin_testing)}
              data-testid="test-login" aria-label={`Test the dialer login for ${r.name}`} onClick={() => void testLogin(r)}>
              {r.signin_testing ? "Testing…" : "Test login"}
            </Button>
          )}
          {off && (
            <Button type="button" variant="outline" size="sm" className="min-h-11 border-green-500/60 text-green-400 hover:text-green-300" disabled={busy !== null}
              data-testid="back-on" aria-label={`Bring ${r.name} back on`} onClick={() => void backOn(r, off)}>
              Back on
            </Button>
          )}
          {canMarkInactive(r) && (
            <Button type="button" variant="destructive" size="sm" className="min-h-11" disabled={busy !== null}
              data-testid="mark-inactive" aria-label={`Turn ${r.name} off for inactivity`} onClick={() => void markInactive(r)}>
              Inactive
            </Button>
          )}
          {r.uid !== null && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <Phone className="h-4 w-4 text-muted-foreground" />
              <span className="w-28">
                <span className="block font-medium">Dialer</span>
                <span className={cn("block text-xs", moving ? "text-amber-400" : r.allowed ? "text-green-400" : "text-muted-foreground")}>
                  {moving ? (r.allowed ? "Turning on…" : "Turning off…") : r.actual === "unknown" ? "Login is gone" : r.allowed ? "On" : "Off"}
                </span>
              </span>
              <Switch checked={Boolean(r.allowed)} disabled={busy !== null || r.actual === "unknown"} data-testid="dialer-switch"
                aria-label={`Dialer login for ${r.name}`} onCheckedChange={(on) => void setDialer(r, on)} />
            </label>
          )}
          {r.user_id && (
            <label className="flex min-h-11 items-center gap-2 text-sm">
              <EyeOff className="h-4 w-4 text-muted-foreground" />
              <span className="w-20">
                <span className="block font-medium">Leads</span>
                <span className={cn("block text-xs", r.leads_paused ? "text-red-300" : "text-green-400")}>{r.leads_paused ? "Hidden" : "On"}</span>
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
  return (
    <Card data-testid="access-switchboard">
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><ToggleRight className="h-4 w-4 text-primary" /> Who can dial and who can see leads</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {q.isPending ? (
          <p className="text-sm text-muted-foreground">Loading…</p>
        ) : (
          <>
            <p className="text-sm text-muted-foreground">
              Dialer off means that person cannot sign in to ReadyMode, and anyone signed in is signed out. It takes about a minute to reach ReadyMode.
              Leads off hides every lead from that person on Galaxy until you switch them back on; nothing is taken away.
              A new dialer login starts off, and a login someone turns back on inside ReadyMode is switched off again.
              On is proven: every 15 minutes each switched-on login is signed in with the password on that person's Home.
              If it stops working it gets a new password and you get a push. Test login checks one right now.
              Inactive closes that person's dialer and hides their leads in one tap, and tells Slack and Discord their seat is open.
              Back on undoes it.
            </p>
            <Input type="search" value={find} onChange={(e) => setFind(e.target.value)} placeholder="Find a person…" aria-label="Find a person" className="h-11 sm:w-72" />
            {shown.length === 0 && <p className="text-sm text-muted-foreground">Nobody by that name.</p>}
            {dialerRows.map(renderRow)}
            {leadOnly.length > 0 && <p className="pt-3 text-sm font-medium">Holding leads, no dialer login</p>}
            {leadOnly.map(renderRow)}
          </>
        )}
      </CardContent>
    </Card>
  );
}
