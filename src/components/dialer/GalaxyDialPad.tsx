import { dialerStateName } from "@/lib/galaxyDialer";
import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Phone, PhoneCall, RotateCcw } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { formatPhoneDisplay } from "@/lib/phone";
import { agoLabel, callResultLabel, handedNumber, typedPhone10 } from "@/lib/galaxyDialPad";

/** One of the agent's own recent calls, as galaxy_my_dialer_recent_calls() returns it. Do-not-call numbers never come back. */
export type RecentCall = {
  phone10: string; first_name: string | null; last_name: string | null; state: string | null;
  lead_id: string | null; at: string; callback: boolean; status: string | null; talk_seconds: number | null;
};

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const db = supabase as unknown as { rpc: Rpc };

const REASONS: Record<string, string> = {
  do_not_call: "That number asked not to be called. It cannot be dialed.",
  not_a_number: "That is not a full US number. Type all 10 digits.",
  no_seat: "Your dialer seat is off. Reload this page and tap Request dialer access.",
};

type Props = {
  /** Places the call. Resolves false when the order did not reach the dialer. */
  onDial: (phone10: string, label: string) => Promise<boolean>;
  /** Set while a dial is on its way, so a second tap does not place a second call. */
  dialing: boolean;
  login: string;
  historyOnly?: boolean;
  now: number;
};

/**
 * Sam, 2026-12-10: "add a way for them to dial a number back and or type in a number to dial".
 * Type a number, or tap someone from your own last 7 days of calls (call-back asks first).
 * Every number is checked against our do-not-call records first; the dialer checks its own lists and the calling hours.
 */
export function GalaxyDialPad({ onDial, dialing, now, login, historyOnly = false }: Props) {
  const [typed, setTyped] = useState(() => (typeof window === "undefined" ? "" : handedNumber(window.location.search)));
  const [said, setSaid] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const [all, setAll] = useState(false);
  const recent = useQuery({
    queryKey: ["galaxy-dialer", "recent-calls", login],
    refetchOnMount: "always",
    refetchInterval: 15_000,
    queryFn: async (): Promise<RecentCall[]> => {
      const { data, error } = await db.rpc("galaxy_my_dialer_recent_calls");
      if (error) throw error;
      return Array.isArray(data) ? [...data as RecentCall[]].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)) : [];
    },
  });
  const shown = useMemo(() => (all ? recent.data ?? [] : (recent.data ?? []).slice(0, 5)), [recent.data, all]);

  const dial = async (raw: string, label: string) => {
    if (dialing || checking) return;
    const phone10 = typedPhone10(raw);
    if (!phone10) { setSaid(REASONS.not_a_number); return; }
    setChecking(true);
    setSaid(null);
    try {
      const { data, error } = await db.rpc("galaxy_my_dialer_dial_check", { p_phone: phone10 });
      if (error) { setSaid("The number check did not answer. Try again in a moment."); return; }
      const res = (data ?? {}) as { ok?: boolean; reason?: string };
      if (!res.ok) { setSaid(REASONS[res.reason ?? ""] ?? "That number cannot be dialed."); return; }
      const sent = await onDial(phone10, label);
      if (!sent) setSaid("That did not reach the dialer. Check your connection and try again.");
      else setTyped("");
    } finally {
      setChecking(false);
    }
  };

  const busy = historyOnly || dialing || checking;
  return (
    <section className="gdp" aria-label="Dial a number">
      {!historyOnly && <form className="gdp__type" onSubmit={(e) => { e.preventDefault(); void dial(typed, formatPhoneDisplay(typed)); }}>
        <Phone className="size-4" aria-hidden />
        <input
          type="tel" inputMode="tel" autoComplete="off" placeholder="Type a number to call"
          aria-label="Phone number to call" value={typed} maxLength={18}
          onChange={(e) => { setTyped(e.target.value); setSaid(null); }}
        />
        <button type="submit" className="gdp__call" disabled={busy || !typed.trim()}>
          {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <PhoneCall className="size-4" aria-hidden />}Call
        </button>
      </form>}
      {typed && !said && typed === handedNumber(typeof window === "undefined" ? "" : window.location.search) ? <p className="gdp__note" role="status">Number ready from your recording. Tap Call.</p> : null}
      {said ? <p className="gdp__said" role="alert">{said}</p> : null}
      <div className="gdp__recent">
        <p className="gdp__label"><RotateCcw className="size-3.5" aria-hidden />{historyOnly ? "My recent calls" : "My recent calls · tap to call back"}</p>
        <button type="button" className="gdp__more" disabled={recent.isFetching} onClick={() => void recent.refetch()}>Refresh calls</button>
        {recent.isLoading ? <p className="gdp__note"><Loader2 className="mr-1 inline size-3.5 animate-spin" aria-hidden />Loading your calls.</p> : null}
        {recent.isError ? <p className="gdp__note" role="alert">Your recent calls did not load. Refresh to try again.</p> : null}
        {recent.data && recent.data.length === 0 ? <p className="gdp__note">No recent calls available. Newly ended calls can take a moment to appear.</p> : null}
        <ul>
          {shown.map((c) => {
            const name = [c.first_name, c.last_name ? `${c.last_name.slice(0, 1)}.` : ""].filter(Boolean).join(" ").trim() || "No name on file";
            return (
              <li key={c.phone10}>
                <button type="button" className={c.callback ? "gdp__person is-callback" : "gdp__person"} disabled={busy} onClick={() => void dial(c.phone10, name)} title={`Call ${name}`}>
                  <span className="gdp__who"><b>{name}</b><small>{[dialerStateName(c.state), formatPhoneDisplay(c.phone10), agoLabel(c.at, now)].filter(Boolean).join(" · ")}</small></span>
                  {(() => { const r = callResultLabel(c.status, c.talk_seconds); return <i className={`gdp__tag gdp__tag--${r.tone}`}>{r.text}</i>; })()}
                  <span className="gdp__go"><PhoneCall className="size-4" aria-hidden /></span>
                </button>
              </li>
            );
          })}
        </ul>
        {(recent.data?.length ?? 0) > 5 ? (
          <button type="button" className="gdp__more" onClick={() => setAll((v) => !v)}>{all ? "Show fewer" : `Show all ${recent.data?.length}`}</button>
        ) : null}
      </div>
    </section>
  );
}
