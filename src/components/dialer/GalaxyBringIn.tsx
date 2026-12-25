import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, PhoneForwarded, PhoneOff, Search, UserPlus, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { HELPERS_KEY, matchHelpers, normalizeHelpers, type Helper, type HelperOnCall, type HelperRow } from "@/lib/galaxyDialerHelpers";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

type Props = {
  helper: HelperOnCall | null;
  onBringIn: (h: Helper) => void;
  onDrop: () => void;
  onHandOff: () => void;
  onClose: () => void;
  /** The site ask in flight: seconds left, or how it ended. */
  asking?: { name: string; left: number; result?: "declined" | "expired" } | null;
  busy?: boolean;
  onConfirmJoined?: () => void;
  onRingNow?: () => void;
  onStopAsking?: () => void;
};

/**
 * "Bring in help": ring a teammate into the live call (Sam, 2026-12-09: "merge in someone to help or close").
 * The customer hears hold music while the teammate's phone rings, then everyone is on. Drop sends the teammate away;
 * Hand off leaves the customer with the teammate and frees this agent for the next call.
 */
export function GalaxyBringIn({ helper, onBringIn, onDrop, onHandOff, onClose, asking = null, busy = false, onConfirmJoined, onRingNow, onStopAsking }: Props) {
  const [q, setQ] = useState("");
  const helpers = useQuery({
    queryKey: HELPERS_KEY, staleTime: 60_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_dialer_helpers");
      if (error) throw new Error(error.message);
      return normalizeHelpers(data as HelperRow[] | null);
    },
  });
  const shown = useMemo(() => matchHelpers(helpers.data ?? [], q).slice(0, 12), [helpers.data, q]);

  return (
    <div className="gbi" role="dialog" aria-label="Bring in help">
      <div className="gbi__head">
        <b><UserPlus className="size-4" aria-hidden />Bring in help</b>
        <button type="button" className="gbi__x" onClick={onClose} aria-label="Close"><X className="size-4" aria-hidden /></button>
      </div>
      {helper ? (
        <div className="gbi__on">
          <p><i aria-hidden />{helper.name} {helper.confirmed ? "is on the call with you." : "· ring requested. Confirm when you hear them."}</p>
          <div className="gbi__row">
            {!helper.confirmed ? <button type="button" className="gbi__btn gbi__btn--go" onClick={onConfirmJoined} disabled={busy}>Helper joined</button> : null}
            <button type="button" className="gbi__btn" disabled={busy} onClick={onDrop}><PhoneOff className="size-4" aria-hidden />Drop {helper.name.split(" ")[0]}</button>
            <button type="button" className="gbi__btn gbi__btn--go" onClick={onHandOff} disabled={busy || !helper.confirmed}><PhoneForwarded className="size-4" aria-hidden />Hand off and take my next call</button>
          </div>
          <p className="gbi__note">The customer stays on the line either way.</p>
        </div>
      ) : asking ? (
        <div className="gbi__on" role="status">
          {asking.result === "declined" ? (
            <p>{asking.name} can't join right now. Ring their phone anyway, or pick someone else.</p>
          ) : asking.result === "expired" ? (
            <p>{asking.name} did not answer on the site. Ring their phone, or pick someone else.</p>
          ) : (
            <p><i aria-hidden />Asking {asking.name} on the site · {asking.left}s. Their whole screen asks them to join; Join rings their phone into this call.</p>
          )}
          <div className="gbi__row">
            <button type="button" className="gbi__btn gbi__btn--go" onClick={onRingNow} disabled={busy}><PhoneForwarded className="size-4" aria-hidden />Ring {asking.name.split(" ")[0]}'s phone now</button>
            <button type="button" className="gbi__btn" onClick={onStopAsking}><X className="size-4" aria-hidden />{asking.result ? "Pick someone else" : "Cancel"}</button>
          </div>
          <p className="gbi__note">The customer stays on the line and hears nothing until someone joins.</p>
        </div>
      ) : (
        <>
          <label className="gbi__find">
            <Search className="size-4" aria-hidden />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a name" autoFocus aria-label="Find a teammate" />
          </label>
          {helpers.isLoading ? <p className="gbi__note"><Loader2 className="mr-1 inline size-4 animate-spin" aria-hidden />Finding your team.</p> : null}
          {helpers.isError ? <p className="gbi__note" role="alert">The team list did not load. Your call is not affected.</p> : null}
          {helpers.data && shown.length === 0 ? <p className="gbi__note">Nobody matches that.</p> : null}
          <ul className="gbi__list">
            {shown.map((h) => (
              <li key={h.agent_id}>
                <button type="button" className="gbi__person" onClick={() => onBringIn(h)} disabled={busy || h.phone.length !== 10} title={h.phone.length !== 10 ? "No phone number on file" : `Ask ${h.name} to join this call`}>
                  <span className={h.on_dialer ? "gbi__dot gbi__dot--on" : "gbi__dot"} aria-hidden />
                  <span className="gbi__who">
                    <b>{h.name}{h.owner ? <small>Owner</small> : null}</b>
                    <small>{h.on_dialer ? "On the dialer now" : h.phone.length === 10 ? "Pops up on their screen" : "No number on file"}{h.deals_30d > 0 ? ` · ${h.deals_30d} ${h.deals_30d === 1 ? "deal" : "deals"} this month` : ""}</small>
                  </span>
                  <PhoneForwarded className="size-4 shrink-0" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <p className="gbi__note">Tap a name: their screen asks them to join, wherever they are on the site. Their Join rings their phone into this call, and the customer hears hold music for a few seconds before all three of you are on.</p>
        </>
      )}
    </div>
  );
}

