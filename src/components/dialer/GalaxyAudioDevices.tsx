import { useCallback, useEffect, useRef, useState } from "react";
import { Headphones, Loader2, Mic, PhoneCall, Volume2 } from "lucide-react";
import { applyPhoneDevices, useGalaxyPhone } from "@/lib/galaxyPhone";

const MIC_KEY = "galaxy-dialer:mic";
const SPK_KEY = "galaxy-dialer:speaker";
type Dev = { id: string; label: string };
type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };

const read = (k: string) => { try { return window.localStorage.getItem(k) ?? ""; } catch { return ""; } };
const keep = (k: string, v: string) => {
  try { window.localStorage.setItem(k, v); } catch { // empty-catch-allow:localstorage-incognito
    /* private mode: the pick lasts this visit only */
  }
};
const named = (list: MediaDeviceInfo[], kind: MediaDeviceKind, word: string): Dev[] =>
  list.filter((d) => d.kind === kind && d.deviceId !== "communications")
    .map((d, i) => ({ id: d.deviceId, label: d.label || `${word} ${i + 1}` }));

/**
 * Headset and speaker (Sam, 2026-12-10: "i should be able to change my input and output devices").
 * Lists what is plugged in, tests the picked microphone (level bar) and speaker (a short tone), and remembers the pick.
 * On the Galaxy phone the picks apply straight to the call (and every later call). A seat still on the dialer's own
 * phone takes no device commands from this page, so there "Use these on my calls" opens that phone's own menus.
 */
export function GalaxyAudioDevices({ onShowPhone }: { onShowPhone: () => void }) {
  const [mics, setMics] = useState<Dev[]>([]);
  const [spks, setSpks] = useState<Dev[]>([]);
  const [micId, setMicId] = useState(read(MIC_KEY));
  const [spkId, setSpkId] = useState(read(SPK_KEY));
  const [state, setState] = useState<"idle" | "asking" | "ready" | "denied" | "none">("idle");
  const [level, setLevel] = useState<number | null>(null);
  const [tone, setTone] = useState<"idle" | "playing" | "done" | "nosink">("idle");
  const galaxyPhone = useGalaxyPhone((s) => s.status !== "off");
  const [applied, setApplied] = useState<string | null>(null);
  const stop = useRef<() => void>(() => undefined);

  const list = useCallback(async () => {
    const all = await navigator.mediaDevices.enumerateDevices();
    const m = named(all, "audioinput", "Microphone"); const s = named(all, "audiooutput", "Speaker");
    setMics(m); setSpks(s);
    setMicId((cur) => (m.some((d) => d.id === cur) ? cur : m[0]?.id ?? ""));
    setSpkId((cur) => (s.some((d) => d.id === cur) ? cur : s[0]?.id ?? ""));
    return m.length;
  }, []);

  const open = useCallback(async () => {
    setState("asking");
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      setState((await list()) ? "ready" : "none");
    } catch (e) {
      setState(e instanceof Error && e.name === "NotFoundError" ? "none" : "denied");
    }
  }, [list]);

  useEffect(() => {
    void open();
    const md = navigator.mediaDevices;
    const changed = () => { void list(); };
    md?.addEventListener?.("devicechange", changed);
    return () => { md?.removeEventListener?.("devicechange", changed); stop.current(); };
  }, [open, list]);

  const testMic = async () => {
    stop.current();
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: micId ? { deviceId: { exact: micId } } : true });
      const ctx = new AudioContext();
      const an = ctx.createAnalyser(); an.fftSize = 512; ctx.createMediaStreamSource(stream).connect(an);
      const buf = new Uint8Array(an.frequencyBinCount);
      const tick = window.setInterval(() => {
        an.getByteTimeDomainData(buf);
        let peak = 0;
        for (const v of buf) peak = Math.max(peak, Math.abs(v - 128));
        setLevel(Math.min(100, Math.round((peak / 128) * 300)));
      }, 100);
      const end = window.setTimeout(() => stop.current(), 15000);
      stop.current = () => { window.clearInterval(tick); window.clearTimeout(end); stream.getTracks().forEach((t) => t.stop()); void ctx.close(); setLevel(null); stop.current = () => undefined; };
    } catch {
      setLevel(null); setState("denied");
    }
  };

  const testSpeaker = async () => {
    setTone("playing");
    const ctx = new AudioContext();
    const out = ctx.createMediaStreamDestination();
    const osc = ctx.createOscillator(); const gain = ctx.createGain();
    osc.frequency.value = 660; gain.gain.value = 0.15; osc.connect(gain).connect(out);
    const el = new Audio() as SinkAudio;
    el.srcObject = out.stream;
    let sink = true;
    if (spkId && el.setSinkId) { try { await el.setSinkId(spkId); } catch { sink = false; } } else if (spkId) sink = false;
    osc.start(); await el.play().catch(() => undefined); // empty-catch-allow:media-api-optional
    window.setTimeout(() => { osc.stop(); el.pause(); void ctx.close(); setTone(sink ? "done" : "nosink"); }, 900);
  };

  const pickMic = (id: string) => { setMicId(id); keep(MIC_KEY, id); stop.current(); };
  const pickSpk = (id: string) => { setSpkId(id); keep(SPK_KEY, id); setTone("idle"); };
  const micName = mics.find((d) => d.id === micId)?.label ?? "your headset";
  const spkName = spks.find((d) => d.id === spkId)?.label ?? "your headset";

  return (
    <section className="gad" aria-label="Headset and speaker">
      <div className="gad__head"><Headphones className="size-4" aria-hidden /><b>Headset and speaker</b></div>
      {state === "asking" ? <p className="gad__note"><Loader2 className="size-4 animate-spin" aria-hidden />Asking Chrome for your audio devices.</p> : null}
      {state === "denied" ? <p className="gad__note gad__note--bad">Chrome blocked the microphone. Click the icon left of the address bar, allow Microphone, then <button type="button" onClick={() => void open()}>try again</button>.</p> : null}
      {state === "none" ? <p className="gad__note gad__note--bad">No microphone found. Plug in the headset, then <button type="button" onClick={() => void open()}>look again</button>.</p> : null}
      {state === "ready" ? (
        <>
          <div className="gad__row">
            <label className="gad__field"><span><Mic className="size-3.5" aria-hidden />Microphone (input)</span>
              <select value={micId} onChange={(e) => pickMic(e.target.value)}>{mics.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}</select>
            </label>
            <button type="button" className="gad__test" onClick={() => (level === null ? void testMic() : stop.current())}>{level === null ? "Test" : "Stop"}</button>
          </div>
          {level !== null ? <i className="gad__meter" aria-label="Microphone level"><span style={{ width: `${level}%` }} /></i> : null}
          <div className="gad__row">
            <label className="gad__field"><span><Volume2 className="size-3.5" aria-hidden />Speaker (output)</span>
              <select value={spkId} onChange={(e) => pickSpk(e.target.value)} disabled={!spks.length}>
                {spks.length ? spks.map((d) => <option key={d.id} value={d.id}>{d.label}</option>) : <option>Chrome's default speaker</option>}
              </select>
            </label>
            <button type="button" className="gad__test" disabled={tone === "playing"} onClick={() => void testSpeaker()}>{tone === "playing" ? "Playing" : "Test"}</button>
          </div>
          {tone === "done" ? <p className="gad__note">Heard the beep? That speaker works.</p> : null}
          {tone === "nosink" ? <p className="gad__note">This browser plays through its default speaker only. Use Chrome on a computer to pick one.</p> : null}
          {galaxyPhone ? (
            <>
              <button type="button" className="gad__use" onClick={() => {
                stop.current();
                void applyPhoneDevices().then((r) => setApplied(!r ? `Saved. Your phone uses ${micName} and ${spkName} from the moment it is on the line.`
                  : r.mic && r.speaker ? `Done. You are on ${micName} and ${spkName} now.`
                  : `${r.mic ? "Microphone switched" : "The microphone did not switch"}; ${r.speaker ? "speaker switched" : "this browser keeps its default speaker"}.`));
              }}><PhoneCall className="size-4" aria-hidden />Use these on my calls</button>
              <p className="gad__how" role="status">{applied ?? "Switches your phone to these right away, even in the middle of a call."}</p>
            </>
          ) : (
            <>
              <button type="button" className="gad__use" onClick={() => { stop.current(); onShowPhone(); }}><PhoneCall className="size-4" aria-hidden />Use these on my calls</button>
              <p className="gad__how">Opens your phone. In its two menus pick <b>{micName}</b> and <b>{spkName}</b>. The speaker switches at once; the microphone switches from your next call. Then press Back to the Galaxy screen.</p>
            </>
          )}
        </>
      ) : null}
    </section>
  );
}
