import { LEAD_TYPES } from "@/lib/galaxyDialer";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { lineType } from "@/lib/galaxyDialPulse";
import "@/styles/galaxy-dialer-more.css";

/**
 * Veterans, Final expense or General, one tap, while on the phones (Sam 12-16: "It must be able to switch from FEX to
 * veterans for everyone"). The dialer host makes the switch between calls; a pick made on a call waits for its result.
 */
export function GalaxyTypeSwitch({ campaign, types }: { campaign: string; types: readonly string[] }) {
  const ask = useDialerEngine((s) => s.typeAsk);
  const status = useDialerEngine((s) => s.callStatus);
  const pos = useDialerEngine(s => s.posOnly);
  const current = lineType(campaign);
  if (!current || types.length < 1 || !types.includes(current)) return null;
  const busy = status === "incall" || status === "dispo" || status === "dead" || status === "saved";
  return (
    <div className="gts" role="radiogroup" aria-label="Leads to call">
      <span className="gts__label">Calling</span>
      {types.map((t) => {
        const waiting = ask === t && t !== current;
        return (
          <button key={t} type="button" role="radio" aria-checked={!pos && (ask ? ask === t : current === t)}
            className={`galaxy-dialer__type gts__btn${!pos && current === t ? " is-on" : ""}${waiting ? " is-next" : ""}`}
            onClick={() => { useDialerEngine.getState().selectPos(false); useDialerEngine.getState().askType(t === current ? null : t); }}>
            <b>{LEAD_TYPES[t] ?? t}{waiting ? (busy ? " · after this call" : " · switching") : ""}</b>
          </button>
        );
      })}
      <button type="button" role="radio" aria-checked={pos} disabled={status !== "paused" || !!ask}
        className={`galaxy-dialer__type gts__btn${pos ? " is-on" : ""}`}
        onClick={() => useDialerEngine.getState().selectPos(true)}>
        <b>POS · Policyholders</b>{status !== "paused" && !pos ? <small>Pause to select</small> : null}
      </button>
    </div>
  );
}
