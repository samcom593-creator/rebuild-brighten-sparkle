import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Headphones, Loader2, Mic, PhoneOff, Power, RefreshCw, Send, Wifi, Wrench, X } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { probeDialer, sendDialerCommand, type DialerSession } from "@/lib/galaxyDialer";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { reloadAdvice } from "@/lib/galaxyDialerLine";
import { GalaxyAudioDevices } from "@/components/dialer/GalaxyAudioDevices";
import "@/styles/galaxy-dialer-more.css";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };

type Props = { session: DialerSession | undefined; live: boolean; onRestart: () => void; onClose: () => void; onShowPhone: () => void; audioFirst?: boolean };

/**
 * Fix my dialer (Sam, 2026-12-10: "allow them to adjust and fix their dialer"). Every repair an agent can do
 * without the office: restart the line, clear a stuck call, sign the line out, test the connection and the
 * microphone, reload, and tell the office when none of that works. It opens on top of the call screen (which lives
 * on the page body, above the page), so it is drawn there too. Escape closes it and focus goes back to the button.
 */
export function GalaxyFixKit({ session, live, onRestart, onClose, onShowPhone, audioFirst = false }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [reach, setReach] = useState<"idle" | "checking" | "ok" | "blocked">("idle");
  const [mic, setMic] = useState<{ state: "idle" | "asking" | "live" | "denied" | "none"; level: number; name: string }>({ state: "idle", level: 0, name: "" });
  const [note, setNote] = useState("");
  const stop = useRef<() => void>(() => undefined);
  useEffect(() => () => stop.current(), []);
  const callStatus = useDialerEngine((s) => s.callStatus);
  const reload = reloadAdvice({ lineRunning: live, callStatus });
  const panelRef = useRef<HTMLElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const panel = panelRef.current;
    panel?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      stop.current();
      closeRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      if (opener?.isConnected && (!document.activeElement || document.activeElement === document.body || panel?.contains(document.activeElement))) opener.focus();
    };
  }, []);

  const ok = session?.ok ? session : null;
  const run = async (what: string, job: () => Promise<boolean | void>, done: string) => {
    setBusy(what); setSaid(null);
    try { const r = await job(); setSaid(r === false ? "The dialer did not take that. Try Restart my line." : done); }
    catch { setSaid("That did not go through. Try Restart my line."); }
    setBusy(null);
  };
  const checkReach = async () => {
    setReach("checking");
    const fine = await probeDialer();
    setReach(fine ? "ok" : "blocked");
  };
  const testMic = async () => {
    stop.current();
    setMic({ state: "asking", level: 0, name: "" });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const track = stream.getAudioTracks()[0];
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser(); an.fftSize = 512; src.connect(an);
      const buf = new Uint8Array(an.frequencyBinCount);
      const tick = window.setInterval(() => {
        an.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setMic({ state: "live", level: Math.min(100, Math.round((peak / 128) * 300)), name: track?.label ?? "" });
      }, 100);
      stop.current = () => { window.clearInterval(tick); stream.getTracks().forEach((t) => t.stop()); void ctx.close(); stop.current = () => undefined; };
    } catch (e) {
      const name = e instanceof Error ? e.name : "";
      setMic({ state: name === "NotFoundError" ? "none" : "denied", level: 0, name: "" });
    }
  };
  const tell = async () => {
    const text = note.trim();
    if (!text) return;
    await run("tell", async () => {
      const { error } = await client.rpc("galaxy_dialer_report_issue", { p_text: text });
      if (error) throw new Error(error.message);
      setNote("");
    }, "Sent. The office sees it on the floor channel.");
  };

  return createPortal(
    <aside ref={panelRef} tabIndex={-1} className="gfx" role="dialog" aria-label={audioFirst ? "Headset" : "Fix my dialer"}>
      <div className="gfx__head">
        {audioFirst ? <Headphones className="size-4" aria-hidden /> : <Wrench className="size-4" aria-hidden />}<b>{audioFirst ? "Headset" : "Fix my dialer"}</b>
        <button type="button" className="gfx__x" onClick={() => { stop.current(); onClose(); }} aria-label="Close"><X className="size-4" aria-hidden /></button>
      </div>
      <p className="gfx__lead">Most problems clear with the first button. Work down the list.</p>
      {audioFirst ? <GalaxyAudioDevices onShowPhone={onShowPhone} /> : null}
      <div className="gfx__grid">
        <button type="button" className="gfx__btn" disabled={!!busy} onClick={() => run("restart", async () => { if (ok && live) await sendDialerCommand(ok, { fn: "logout" }); stop.current(); onRestart(); onClose(); }, "Restarting your line.")}>
          <RefreshCw className="size-5" aria-hidden /><b>Restart my line</b><small>Signs the line out and back in. Fixes no audio, frozen screen, stuck "connecting".</small>
        </button>
        <button type="button" className="gfx__btn" disabled={!ok || !live || !!busy} onClick={() => run("clear", async () => (await sendDialerCommand(ok!, { fn: "hangup" })) && sendDialerCommand(ok!, { fn: "pause" }), "Call cleared. You are paused; press Resume when ready.")}>
          {busy === "clear" ? <Loader2 className="size-5 animate-spin" aria-hidden /> : <PhoneOff className="size-5" aria-hidden />}<b>Clear a stuck call</b><small>Hangs up whatever the dialer thinks is still on the line.</small>
        </button>
        <button type="button" className="gfx__btn" disabled={!ok || !live || !!busy} onClick={() => run("out", async () => { const r = await sendDialerCommand(ok!, { fn: "logout" }); stop.current(); onRestart(); onClose(); return r; }, "Signed out.")}>
          {busy === "out" ? <Loader2 className="size-5 animate-spin" aria-hidden /> : <Power className="size-5" aria-hidden />}<b>Sign the line out and start fresh</b><small>For "already logged in" or a seat that will not take calls.</small>
        </button>
        <button type="button" className="gfx__btn" disabled={reach === "checking"} onClick={() => void checkReach()}>
          {reach === "checking" ? <Loader2 className="size-5 animate-spin" aria-hidden /> : <Wifi className="size-5" aria-hidden />}<b>Check my connection</b>
          <small>{reach === "ok" ? "The dialer answers from here. Connection is fine." : reach === "blocked" ? "The dialer does not answer from this network. Try another Wi-Fi, turn off a VPN, or use your phone's hotspot." : "Tests whether this computer can reach the dialer."}</small>
        </button>
        <button type="button" className="gfx__btn" onClick={() => void testMic()}>
          <Mic className="size-5" aria-hidden /><b>Test my microphone</b>
          <small>
            {mic.state === "live" ? `Hearing you${mic.name ? ` on ${mic.name}` : ""}. Speak and watch the bar.` : mic.state === "denied" ? "Chrome blocked the microphone. Click the lock icon by the address bar, allow Microphone, then Restart my line." : mic.state === "none" ? "No microphone found. Plug in the headset, then try again." : mic.state === "asking" ? "Asking Chrome for the microphone." : "Shows whether Chrome hears your headset."}
          </small>
          {mic.state === "live" ? <i className="gfx__meter" aria-hidden><span style={{ width: `${mic.level}%` }} /></i> : null}
        </button>
        <button type="button" className="gfx__btn" disabled={reload.disabled} onClick={() => window.location.reload()}>
          <RefreshCw className="size-5" aria-hidden /><b>Reload the whole page</b><small>{reload.text}</small>
        </button>
      </div>
      {audioFirst ? null : <GalaxyAudioDevices onShowPhone={onShowPhone} />}
      <div className="gfx__tell">
        <label htmlFor="gfx-note"><b>Still stuck? Tell the office</b><small>Say what you see. It lands on the floor channel with your name and line.</small></label>
        <textarea id="gfx-note" value={note} onChange={(e) => setNote(e.target.value)} rows={2} maxLength={400} placeholder="No audio on calls since 10:20, restarted twice" />
        <button type="button" className="gfx__send" disabled={!note.trim() || busy === "tell"} onClick={() => void tell()}>{busy === "tell" ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}Send to the office</button>
      </div>
      {said ? <p className="gfx__said" role="status">{said}</p> : null}
    </aside>,
    document.body,
  );
}
