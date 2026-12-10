import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, PhoneForwarded, PhoneOff, Search, UserPlus, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { HELPERS_KEY, matchHelpers, type Helper, type HelperOnCall } from "@/lib/galaxyDialerHelpers";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

type Props = {
  helper: HelperOnCall | null;
  onBringIn: (h: Helper) => void;
  onDrop: () => void;
  onHandOff: () => void;
  onClose: () => void;
};

/**
 * "Bring in help": ring a teammate into the live call (Sam, 2026-12-09: "merge in someone to help or close").
 * The customer hears hold music while the teammate's phone rings, then everyone is on. Drop sends the teammate away;
 * Hand off leaves the customer with the teammate and frees this agent for the next call.
 */
export function GalaxyBringIn({ helper, onBringIn, onDrop, onHandOff, onClose }: Props) {
  const [q, setQ] = useState("");
  const helpers = useQuery({
    queryKey: HELPERS_KEY, staleTime: 60_000, retry: 1,
    queryFn: async () => {
      const { data, error } = await client.rpc("galaxy_dialer_helpers");
      if (error) throw new Error(error.message);
      return (data as Helper[]) ?? [];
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
          <p><i aria-hidden />{helper.name} is on the call with you.</p>
          <div className="gbi__row">
            <button type="button" className="gbi__btn" onClick={onDrop}><PhoneOff className="size-4" aria-hidden />Drop {helper.name.split(" ")[0]}</button>
            <button type="button" className="gbi__btn gbi__btn--go" onClick={onHandOff}><PhoneForwarded className="size-4" aria-hidden />Hand off and take my next call</button>
          </div>
          <p className="gbi__note">The customer stays on the line either way.</p>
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
                <button type="button" className="gbi__person" onClick={() => onBringIn(h)} disabled={h.phone.length !== 10} title={h.phone.length !== 10 ? "No phone number on file" : `Ring ${h.name} into this call`}>
                  <span className={h.on_dialer ? "gbi__dot gbi__dot--on" : "gbi__dot"} aria-hidden />
                  <span className="gbi__who">
                    <b>{h.name}{h.owner ? <small>Owner</small> : null}</b>
                    <small>{h.on_dialer ? "On the dialer now" : h.phone.length === 10 ? "Rings their phone" : "No number on file"}{h.deals_30d > 0 ? ` · ${h.deals_30d} ${h.deals_30d === 1 ? "deal" : "deals"} this month` : ""}</small>
                  </span>
                  <PhoneForwarded className="size-4 shrink-0" aria-hidden />
                </button>
              </li>
            ))}
          </ul>
          <p className="gbi__note">Tap a name: the customer hears hold music for a few seconds, then all three of you are on.</p>
        </>
      )}
    </div>
  );
}

