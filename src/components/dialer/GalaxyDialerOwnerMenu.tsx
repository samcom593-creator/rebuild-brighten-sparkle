import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { campaignLabel, campaignStanding, countAge, noRealLeads, seatNow, talkToday, type DialerFloor } from "@/lib/galaxyDialer";
import { OWNER_DUES_KEY, ownerDuesText, type OwnerDues } from "@/lib/galaxyDialerDues";
import { GalaxyDialerOwnerDues } from "@/components/dialer/GalaxyDialerDues";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };
const KEY = ["galaxy-dialer", "floor"];

async function call(fn: string, args?: Record<string, unknown>): Promise<DialerFloor> {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw new Error(error.message);
  return data as DialerFloor;
}

/**
 * The owner's menu on Galaxy Dialer: leads in every state, who is on, and a switch per agent.
 * Sam, 2026-12-09: "confirm leads are there give more of a menu and more options to get my team on it".
 */
export function GalaxyDialerOwnerMenu() {
  const cache = useQueryClient();
  const floor = useQuery({ queryKey: KEY, queryFn: () => call("galaxy_owner_dialer_floor"), refetchInterval: 30_000, staleTime: 10_000, retry: 1 });
  const move = useMutation({
    mutationFn: (seat: { user: string; on: boolean }) => call("galaxy_owner_dialer_seat", { p_user_id: seat.user, p_on: seat.on }),
    onSuccess: (data) => { cache.setQueryData(KEY, data); void cache.invalidateQueries({ queryKey: OWNER_DUES_KEY }); },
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
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, []);

  if (floor.isLoading) return <p className="gdm__note"><Loader2 className="mr-2 inline size-4 animate-spin" aria-hidden />Asking the dialer.</p>;
  if (floor.isError || !floor.data) {
    return (
      <div role="alert" className="gdm__note">
        The team list did not load. Nothing was changed.
        <button type="button" className="gdm__retry" onClick={() => void floor.refetch()}>Try again</button>
      </div>
    );
  }
  const data = floor.data;
  const states = data.campaigns.filter((c) => c.id !== "GXTEST");
  const test = data.campaigns.find((c) => c.id === "GXTEST");
  const team = data.seats.filter((s) => s.can_switch);
  const others = data.seats.filter((s) => !s.can_switch);
  const waiting = team.filter((s) => s.on && s.campaigns.length === 0).length;
  const loaded = [...states].filter((c) => c.total > 0).sort((x, y) => y.total - x.total);
  const empty = states.filter((c) => c.total === 0);
  const onStates = states.filter((c) => c.active);
  const totalLeads = states.reduce((n, c) => n + c.total, 0);
  const readyNow = states.reduce((n, c) => n + c.dialable, 0);

  return (
    <div className="gdm">
      <p className={data.fresh ? "gdm__age" : "gdm__age gdm__age--old"}>
        The dialer's own numbers, {countAge(data.taken_at, now)}.{data.fresh ? "" : " The dialer has not answered since, so these may be out of date."}
      </p>
      {noRealLeads(data) ? (
        <p className="gdm__flag" role="status">
          <b>No real leads are loaded yet.</b> Every state list is empty, so only the test line can dial.
        </p>
      ) : null}

      <section aria-labelledby="gdm-team">
        <h3 id="gdm-team" className="gdm__h">Put people on the dialer<small>{team.filter((s) => s.on).length} of {team.length} seats on · tap On/Off to open or close someone's dialer</small></h3>
        <ul className="gdm__rows">
          {[...others, ...team].map((seat) => {
            const state = seatNow(seat, now);
            const busy = move.isPending && move.variables?.user === seat.user_id;
            const owed = seat.can_switch ? dues.data?.seats.find((d) => d.user_id === seat.user_id) : undefined;
            const owedText = owed ? ownerDuesText(owed) : null;
            return (
              <li key={seat.user_id} className="gdm__row gdm__row--seat">
                <div className="gdm__who">
                  <b className="gdm__name">{seat.mine ? `${seat.name} (you)` : seat.name}</b>
                  <small>{seat.states.length ? seat.states.join(", ") : seat.campaigns.map(campaignLabel).join(", ") || "No state on file"}</small>
                  {owedText ? <small className={`gdm__dues gdm__dues--${owedText.tone}`}>{owedText.text}</small> : null}
                </div>
                <span className={`gdm__state gdm__state--${state.tone}`}>{state.text}</span>
                <span className="gdm__today">{seat.calls_today} {seat.calls_today === 1 ? "call" : "calls"} · {talkToday(seat.talk_today)}</span>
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
        <p className="gdm__note">
          Switch a seat on and the dialer opens for that agent the moment one of their states has leads. They get an email with the steps then.
          Switching a seat back on clears a no-sale stop and covers an unpaid week.
          {waiting > 0 ? ` ${waiting} ${waiting === 1 ? "seat is" : "seats are"} on and waiting for leads.` : ""}
        </p>
      </section>

      <section aria-labelledby="gdm-leads">
        <h3 id="gdm-leads" className="gdm__h">Leads by state<small>{totalLeads.toLocaleString("en-US")} loaded · {onStates.length} states on · {readyNow.toLocaleString("en-US")} queued to ring right now</small></h3>
        <ul className="gdm__tiles gdm__tiles--scroll">
          {loaded.map((c) => (
            <li key={c.id} className={`gdm__tile${c.active ? (c.dialable > 0 ? " is-live" : " is-on") : " is-off"}`} title={campaignStanding(c).text}>
              <i aria-hidden /><b>{campaignLabel(c.id).replace(/^Galaxy /, "")}</b>
              <span className="gdm__tile-n">{c.total.toLocaleString("en-US")}</span>
              <small>{c.active ? (c.dialable > 0 ? `${c.dialable.toLocaleString("en-US")} queued` : "on") : "off"}</small>
            </li>
          ))}
        </ul>
        {empty.length ? <p className="gdm__note">No leads yet: {empty.map((c) => campaignLabel(c.id).replace(/^Galaxy /, "")).join(", ")}.</p> : null}
        {test ? <p className="gdm__note">Test line: {test.total === 1 ? "on, one number, your own cell" : campaignStanding(test).text.toLowerCase()}.</p> : null}
        <p className="gdm__note">"Queued" is the handful the dialer keeps ready to ring next; it refills from the loaded leads as agents dial.</p>
      </section>

      <GalaxyDialerOwnerDues />
    </div>
  );
}
