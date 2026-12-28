import { dialerQuery, dialerReadGuard } from "@/lib/dialerReadGuard";
import { dialerStateName } from "@/lib/galaxyDialer";
import { useCallback, useEffect, useRef, useState } from "react";
import { PhoneIncoming, PhoneCall, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const db = supabase as unknown as { rpc: Rpc };

type MergeAsk = { id: string; from_name: string; lead_first: string | null; lead_state: string | null; created_at: string };
type Shown = { ask: MergeAsk; phase: "ask" | "joining" | "gone" | "failed" };

/** How long an ask stays open on the teammate's screen. The server closes it at 60 seconds. */
const OPEN_MS = 50_000;

/** Two short rising tones, the same pattern every two seconds while the ask is up. Silent if the browser refuses sound. */
function useAlertTone(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    let ctx: AudioContext | null = null;
    try { ctx = new Ctx(); } catch { return; } // empty-catch-allow:alert-tone-optional (no sound device: the screen alone still asks)
    const ring = () => {
      if (!ctx) return;
      const t = ctx.currentTime;
      [660, 880].forEach((hz, i) => {
        const osc = ctx!.createOscillator(), gain = ctx!.createGain();
        osc.frequency.value = hz;
        gain.gain.setValueAtTime(0.0001, t + i * 0.22);
        gain.gain.exponentialRampToValueAtTime(0.25, t + i * 0.22 + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.22 + 0.2);
        osc.connect(gain).connect(ctx!.destination);
        osc.start(t + i * 0.22);
        osc.stop(t + i * 0.22 + 0.21);
      });
    };
    ring();
    const t = window.setInterval(ring, 2000);
    // empty-catch-allow:alert-tone-close (the sound device is already gone; nothing left to stop)
    return () => { window.clearInterval(t); void ctx?.close().catch(() => undefined); };
  }, [on]);
}

/** The tab title flashes while the ask is up, so a teammate on another tab sees it too. */
function useTitleFlash(text: string | null) {
  useEffect(() => {
    if (!text) return;
    const before = document.title;
    let flip = false;
    const t = window.setInterval(() => { flip = !flip; document.title = flip ? text : before; }, 900);
    return () => { window.clearInterval(t); document.title = before; };
  }, [text]);
}

/**
 * "Come into my call" (Sam, 2026-12-10): a teammate on a live call taps this person in Bring in help, and whatever page
 * of the site this person is on, the whole screen asks them to join. Join rings their phone into that call by itself.
 * Mounted for everyone signed in; it listens only to asks addressed to them.
 */
export default function GalaxyMergeAskListener({ userId }: { userId: string }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const answered = useRef(new Set<string>());
  const joinRef = useRef<HTMLButtonElement>(null);

  const receive = useCallback((data: unknown) => {
    const open = ((data as MergeAsk[] | null) ?? []).filter((a) => !answered.current.has(a.id));
    setShown((cur) => {
      if (cur && cur.phase !== "ask") return cur;                    // a joined or failed note stays until it closes itself
      if (open.length === 0) return cur ? { ...cur, phase: "gone" } : null; // taken back, or answered on another tab
      return cur?.ask.id === open[0].id ? cur : { ask: open[0], phase: "ask" };
    });
  }, []);

  useEffect(() => {
    const guard = dialerReadGuard(
      signal => dialerQuery("galaxy_my_dialer_merge_asks", signal),
      receive,
      () => undefined,
      7000,
    );
    void guard.read();
    const channel = supabase
      .channel(`merge-asks-${userId}`)
      .on("postgres_changes", { event: "*", schema: "public", table: "dialer_merge_asks", filter: `to_user=eq.${userId}` }, () => { void guard.read(true); })
      .subscribe();
    // The live channel can miss a beat (sleep, reconnect): read again when the tab comes back, and every 30 seconds.
    const onVisible = () => { if (document.visibilityState === "visible") void guard.read(); };
    document.addEventListener("visibilitychange", onVisible);
    const t = window.setInterval(() => { if (document.visibilityState === "visible") void guard.read(); }, 30_000);
    return () => {
      guard.stop();
      void supabase.removeChannel(channel);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(t);
    };
  }, [userId, receive]);

  const asking = shown?.phase === "ask";
  useEffect(() => {
    if (!shown) return;
    const t = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(t);
  }, [shown]);
  useEffect(() => { if (asking) joinRef.current?.focus(); }, [asking, shown?.ask.id]);
  // Notes close themselves; an ask closes when its time is up.
  useEffect(() => {
    if (!shown) return;
    const left = shown.phase === "ask" ? Date.parse(shown.ask.created_at) + OPEN_MS - Date.now() : shown.phase === "joining" ? 30_000 : 4_000;
    const t = window.setTimeout(() => {
      answered.current.add(shown.ask.id); // timed out here: never shown again, even while the server still holds it
      setShown((cur) => (cur?.ask.id === shown.ask.id && cur.phase === shown.phase ? null : cur));
    }, Math.max(0, left));
    return () => window.clearTimeout(t);
  }, [shown]);
  useAlertTone(asking);
  useTitleFlash(asking && shown ? `${shown.ask.from_name.split(" ")[0]} needs you on a call` : null);

  const answer = async (join: boolean) => {
    if (!shown) return;
    const ask = shown.ask;
    answered.current.add(ask.id);
    if (!join) setShown(null);
    const { data, error } = await db.rpc("galaxy_dialer_merge_answer", { p_id: ask.id, p_join: join });
    const ok = !error && (data as { ok?: boolean } | null)?.ok === true;
    if (join) setShown({ ask, phase: ok ? "joining" : error ? "failed" : "gone" });
  };

  if (!shown) return null;
  const who = shown.ask.from_name.split(" ")[0] || "A teammate";
  const caller = [shown.ask.lead_first, dialerStateName(shown.ask.lead_state)].filter(Boolean).join(" · ");
  const secondsLeft = Math.max(0, Math.ceil((Date.parse(shown.ask.created_at) + OPEN_MS - now) / 1000));
  return (
    <div className={`gma gma--${shown.phase}`} role="alertdialog" aria-modal="true" aria-labelledby="gma-title" aria-describedby="gma-sub">
      <div className="gma__card">
        {shown.phase === "ask" ? (
          <>
            <div className="gma__ring" aria-hidden><PhoneIncoming className="size-12" /></div>
            <h2 id="gma-title" className="gma__title">{who} is bringing you into a live call</h2>
            <p id="gma-sub" className="gma__sub">{caller ? <>On the line: <b>{caller}</b>.</> : "A customer is on the line."} Tap Join and your phone rings straight into the call.</p>
            <button ref={joinRef} type="button" className="gma__join" onClick={() => void answer(true)}><PhoneCall className="size-6" aria-hidden />Join the call</button>
            <button type="button" className="gma__no" onClick={() => void answer(false)}><X className="size-4" aria-hidden />Can't right now</button>
            <p className="gma__left">Closes in {secondsLeft}s</p>
          </>
        ) : shown.phase === "joining" ? (
          <>
            <div className="gma__ring gma__ring--go" aria-hidden><PhoneCall className="size-12" /></div>
            <h2 id="gma-title" className="gma__title">Answer your phone</h2>
            <p id="gma-sub" className="gma__sub">{who}'s line is calling you now. Pick up and you're on the call{caller ? ` with ${shown.ask.lead_first ?? "them"}` : ""}.</p>
            <button type="button" className="gma__no" onClick={() => setShown(null)}>Done</button>
          </>
        ) : (
          <>
            <h2 id="gma-title" className="gma__title">{shown.phase === "failed" ? "That did not go through" : "That ask ended"}</h2>
            <p id="gma-sub" className="gma__sub">{shown.phase === "failed" ? `Check your connection. ${who} can still ring your phone.` : `${who} found help or the call ended. Nothing to do.`}</p>
            <button type="button" className="gma__no" onClick={() => setShown(null)}>Close</button>
          </>
        )}
      </div>
    </div>
  );
}
