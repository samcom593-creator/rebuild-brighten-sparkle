import { dialerQuery, dialerReadGuard } from "@/lib/dialerReadGuard";
import { useEffect, useRef, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import type { DialerState } from "@/lib/galaxyDialer";

/** How often the row is re-read. The live channel usually gets there first; this is what keeps the screen honest if it drops. */
const REFRESH_MS = 2500;

export type DialerStateFeed = {
  /** The agent's own row, or null when the dialer has never reported for this login. */
  state: DialerState | null;
  /** True once the row has been read at least once. */
  loaded: boolean;
  /** This browser's clock when the current status first showed up here. */
  statusSeenAt: number;
  /** This browser's clock when the current call first showed up here, or null between calls. */
  callSeenAt: number | null;
  /** Reads are failing: the screen may be behind. */
  stale: boolean;
};

/**
 * What the dialer says this agent is doing, kept current. An agent can read only their own row (row rule in the database).
 */
export function useDialerState(login: string | null, active: boolean): DialerStateFeed {
  const [feed, setFeed] = useState<DialerStateFeed>({ state: null, loaded: false, statusSeenAt: Date.now(), callSeenAt: null, stale: false });
  const failures = useRef(0);

  useEffect(() => {
    if (!login || !active) return;
    let stopped = false;

    const take = (row: DialerState | null) => {
      if (stopped) return;
      failures.current = 0;
      setFeed((prev) => {
        if (prev.loaded && !prev.stale && (prev.state?.updated_at ?? null) === (row?.updated_at ?? null)) return prev;
        // An older copy must never replace a newer one (the live channel and the re-read can cross).
        if (row && prev.state && Date.parse(row.updated_at) < Date.parse(prev.state.updated_at)) return prev;
        const now = Date.now();
        const statusChanged = (prev.state?.status ?? null) !== (row?.status ?? null);
        const onCall = row?.status === "incall" || row?.status === "dead" || row?.status === "dispo";
        const sameCall = onCall && prev.callSeenAt !== null && prev.state?.lead_id === row?.lead_id && prev.state?.call_started_at === row?.call_started_at;
        return {
          state: row,
          loaded: true,
          statusSeenAt: statusChanged ? now : prev.statusSeenAt,
          callSeenAt: onCall ? (sameCall ? prev.callSeenAt : now) : null,
          stale: false,
        };
      });
    };

    failures.current = 0;
    const guard = dialerReadGuard(
      signal => dialerQuery("galaxy_my_dialer_state", signal),
      data => take((data as DialerState | null) ?? null),
      () => {
        failures.current += 1;
        if (failures.current >= 2) setFeed(prev => prev.stale ? prev : { ...prev, stale: true });
      },
      6000,
    );
    void guard.read();
    const timer = window.setInterval(() => { if (!document.hidden || failures.current === 0) void guard.read(); }, REFRESH_MS);
    const onVisible = () => { if (!document.hidden) void guard.read(); };
    document.addEventListener("visibilitychange", onVisible);
    const channel = supabase
      .channel(`dialer-state-${login}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "dialer_agent_state", filter: `dialer_user=eq.${login}` }, (payload) => {
        const row = payload.new as DialerState | undefined;
        if (row && row.dialer_user === login) { guard.recovered(); take(row); }
      })
      .subscribe();

    return () => {
      stopped = true;
      guard.stop();
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
      void supabase.removeChannel(channel);
    };
  }, [login, active]);

  return feed;
}
