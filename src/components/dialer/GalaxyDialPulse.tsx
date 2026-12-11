import { useQuery } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { PULSE_LABEL, pulseSummary, quietFor, type DialPulse } from "@/lib/galaxyDialPulse";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

async function loadPulse(campaign: string): Promise<DialPulse> {
  const { data, error } = await client.rpc("galaxy_my_dial_pulse", { p_campaign: campaign || null });
  if (error) throw new Error(error.message);
  return (data ?? { ok: false }) as DialPulse;
}

/**
 * The strip over the call screen while an agent dials: what the dialer just did for them (voicemail skipped, no answer,
 * live person), newest first, so a quiet minute reads as "it is working" and not "it is broken". Fixed height, so the
 * line under it never jumps when results arrive.
 */
export function GalaxyDialPulse({ campaign }: { campaign: string }) {
  const pulse = useQuery({ queryKey: ["galaxy-dialer", "pulse", campaign], queryFn: () => loadPulse(campaign), refetchInterval: 20_000, staleTime: 15_000, retry: 1 });
  const d = pulse.data;
  const quiet = quietFor(d, Date.now());
  const recent = (d?.ok ? d.recent ?? [] : []).slice(0, 10);
  return (
    <div className="gdp" role="status" aria-live="polite">
      <p className="gdp__sum"><i className="gdp__dot" aria-hidden />{pulseSummary(d)}</p>
      <ol className="gdp__row" aria-label="Last calls the dialer made for you, newest first">
        {recent.map((e) => (
          <li key={`${e.at}-${e.k}`} className={`gdp__chip gdp__chip--${e.k}`}>{PULSE_LABEL[e.k] ?? e.k}</li>
        ))}
        {recent.length === 0 ? <li className="gdp__chip gdp__chip--na">Dialing…</li> : null}
      </ol>
      <p className="gdp__note">
        {quiet !== null && quiet > 180
          ? "Nothing dialed in the last 3 minutes. If you are on Ready, tap Fix my dialer."
          : "Voicemails are hung up for you, so you only hear real people. Stay on Ready: the next call comes in by itself."}
      </p>
    </div>
  );
}
