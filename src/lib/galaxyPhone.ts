import { create } from "zustand";
import type { UA } from "jssip/lib/UA";
import type { RTCSession } from "jssip/lib/RTCSession";

/**
 * The Galaxy phone (Sam, 2026-12-10: "how does the dialer not have a mute button"). The dialer's own phone runs inside
 * its agent page, which our site cannot reach, so nothing on the call screen could mute it. A seat on the Galaxy phone
 * signs its dialer extension in from this page instead: the dialer rings it once the agent is signed in, it answers by
 * itself, and the call screen can mute it, show the mic level and ring it again. Same server, same settings and the
 * same network path as the dialer's own phone (no relay server), proven on the pool test seat 2026-12-10.
 *
 * One phone per tab, held outside React so moving between pages never touches it. The library loads only when a
 * seat on the Galaxy phone starts a line.
 */
export const PHONE_HOST = "galaxydialer.galaxyfinancial.org";
export const PHONE_SOCKET = `wss://${PHONE_HOST}:8089/ws`;

export type PhoneCreds = { ext: string; secret: string };
export type PhoneStatus = "off" | "connecting" | "ready" | "ringing" | "oncall" | "failed";

type PhoneState = {
  status: PhoneStatus;
  muted: boolean;
  /** 0 to 1: how loud the agent's mic is right now. Zero while muted. */
  level: number;
  /** The agent's speaker volume, 0 to 1. */
  volume: number;
  /** Why the phone is not working, in plain words, or null. */
  error: string | null;
  /** Calls this phone has answered on this line; the dialer rings it once per sign-in and again on "Ring my phone". */
  answered: number;
  /** Each time the line to the dialer drops while the phone is signed in (the host rings it back). */
  drops: number;
  /** When this phone was started (ms), so the screen can tell a first ring that is still on its way from a missing one. */
  since: number;
};

const initial: PhoneState = { status: "off", muted: false, level: 0, volume: 1, error: null, answered: 0, drops: 0, since: 0 };
export const useGalaxyPhone = create<PhoneState>(() => ({ ...initial }));
const set = (patch: Partial<PhoneState>) => useGalaxyPhone.setState(patch);

let ua: UA | null = null;
let call: RTCSession | null = null;
let speaker: HTMLAudioElement | null = null;
let meter: { ctx: AudioContext; timer: number } | null = null;
let gen = 0;
let stopping = false;

const MIC: MediaTrackConstraints = { echoCancellation: true, noiseSuppression: true, autoGainControl: true };
// The Headset panel's picks (GalaxyAudioDevices). "ideal": an unplugged headset falls back to the default device
// instead of failing the call.
const MIC_KEY = "galaxy-dialer:mic";
const SPK_KEY = "galaxy-dialer:speaker";
const saved = (k: string) => { try { return window.localStorage.getItem(k) ?? ""; } catch { return ""; } };
/** The mic picked in the Headset panel (the listen phone uses it too). */
export const micConstraints = (): MediaTrackConstraints => {
  const id = saved(MIC_KEY);
  return id ? { ...MIC, deviceId: { ideal: id } } : MIC;
};
type SinkAudio = HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
/** Plays an audio element through the speaker picked in the Headset panel. False when the browser could not switch it. */
export async function routeToSavedSpeaker(audio: HTMLAudioElement | null): Promise<boolean> {
  const id = saved(SPK_KEY);
  const el = audio as SinkAudio | null;
  if (!el || !el.setSinkId) return !id;
  try { await el.setSinkId(id || ""); return true; } catch { return false; }
}
const applySpeaker = () => routeToSavedSpeaker(speaker);

function stopMeter() {
  if (!meter) return;
  window.clearInterval(meter.timer);
  void meter.ctx.close().catch(() => undefined); // empty-catch-allow:meter-close
  meter = null;
  set({ level: 0 });
}

/** How loud the agent is, read from the very track the dialer hears, so a muted phone reads zero. */
function startMeter(session: RTCSession) {
  stopMeter();
  const track = session.connection?.getSenders().find((s) => s.track?.kind === "audio")?.track;
  const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!track || !Ctx) return;
  try {
    const ctx = new Ctx();
    const source = ctx.createMediaStreamSource(new MediaStream([track]));
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    source.connect(analyser);
    const buf = new Float32Array(analyser.fftSize);
    let last = 0;
    const timer = window.setInterval(() => {
      analyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      const level = Math.min(1, Math.sqrt(sum / buf.length) * 5);
      if (Math.abs(level - last) > 0.04 || (level === 0 && last !== 0)) { last = level; set({ level }); }
    }, 120);
    meter = { ctx, timer };
    if (ctx.state === "suspended") void ctx.resume().catch(() => undefined); // empty-catch-allow:meter-resume
  } catch {
    meter = null; // empty-catch-allow:meter-unavailable
  }
}

function playRemote(stream: MediaStream) {
  if (!speaker) {
    speaker = new Audio();
    speaker.autoplay = true;
  }
  speaker.srcObject = stream;
  speaker.volume = useGalaxyPhone.getState().volume;
  void applySpeaker();
  void speaker.play().catch(() => undefined); // empty-catch-allow:autoplay-retried-on-next-track
}

function answer(session: RTCSession, my: number) {
  call = session;
  set({ status: "ringing", muted: false });
  session.on("peerconnection", ({ peerconnection }) => {
    peerconnection.addEventListener("track", (ev: RTCTrackEvent) => {
      if (my === gen && ev.streams[0]) playRemote(ev.streams[0]);
    });
  });
  session.on("confirmed", () => {
    if (my !== gen || call !== session) return;
    set({ status: "oncall", error: null, muted: false, answered: useGalaxyPhone.getState().answered + 1 });
    startMeter(session);
  });
  const done = () => {
    if (my !== gen || call !== session) return;
    call = null;
    stopMeter();
    const s = useGalaxyPhone.getState();
    set({ status: ua?.isRegistered() ? "ready" : "connecting", muted: false, drops: stopping ? s.drops : s.drops + 1 });
  };
  session.on("ended", done);
  session.on("failed", done);
  session.answer({ mediaConstraints: { audio: micConstraints(), video: false }, pcConfig: { iceServers: [] } });
}

/**
 * Sign the seat's phone in. Resolves "ready" once the dialer accepts it, "mic" when the browser will not give the
 * microphone, or "failed" when the dialer refused it or did not answer in 15 seconds.
 */
export async function startPhone(creds: PhoneCreds): Promise<"ready" | "mic" | "failed"> {
  stopPhone();
  const my = ++gen;
  stopping = false;
  set({ ...initial, volume: useGalaxyPhone.getState().volume, status: "connecting", since: Date.now() });
  try {
    const probe = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() });
    probe.getTracks().forEach((t) => t.stop());
  } catch {
    if (my === gen) set({ status: "failed", error: "The browser is blocking the microphone. Allow it for this site, then Start again." });
    return "mic";
  }
  let JsSIP: typeof import("jssip");
  try {
    JsSIP = await import("jssip");
  } catch {
    if (my === gen) set({ status: "failed", error: "The phone did not load. Check the connection, then Start again." });
    return "failed";
  }
  if (my !== gen) return "failed";
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r: "ready" | "failed") => { if (!settled) { settled = true; resolve(r); } };
    const phone = new JsSIP.UA({
      sockets: [new JsSIP.WebSocketInterface(PHONE_SOCKET)],
      uri: `sip:${creds.ext}@${PHONE_HOST}`,
      password: creds.secret,
      register: true,
      session_timers: false,
      register_expires: 120,
      connection_recovery_min_interval: 2,
      connection_recovery_max_interval: 30,
      user_agent: "Galaxy phone",
    });
    ua = phone;
    phone.on("registered", () => {
      if (my !== gen) return;
      if (!call) set({ status: "ready", error: null });
      finish("ready");
    });
    phone.on("registrationFailed", (e: { cause?: string }) => {
      if (my !== gen) return;
      if (!call) set({ status: "failed", error: `The dialer refused the phone (${e.cause ?? "no reason"}).` });
      finish("failed");
    });
    phone.on("disconnected", () => {
      if (my !== gen || call) return;
      if (useGalaxyPhone.getState().status === "ready") set({ status: "connecting" });
    });
    phone.on("newRTCSession", ({ session, originator }: { session: RTCSession; originator: string }) => {
      if (my !== gen || originator !== "remote") return;
      // One line per agent: a second ring while the first is up is turned away.
      if (call && !call.isEnded()) { session.terminate({ status_code: 486 }); return; }
      answer(session, my);
    });
    phone.start();
    window.setTimeout(() => {
      if (my !== gen || settled) return;
      set({ status: "failed", error: "The phone could not reach the dialer." });
      finish("failed");
    }, 15_000);
  });
}

/** Hang the phone up and sign it out. Safe to call at any time. */
export function stopPhone() {
  gen++;
  stopping = true;
  stopMeter();
  try { if (call && !call.isEnded()) call.terminate(); } catch { /* empty-catch-allow:already-ended */ }
  call = null;
  try { ua?.unregister({ all: false }); } catch { /* empty-catch-allow:already-signed-out */ }
  try { ua?.stop(); } catch { /* empty-catch-allow:already-stopped */ }
  ua = null;
  if (speaker) { speaker.pause(); speaker.srcObject = null; }
  set({ ...initial, volume: useGalaxyPhone.getState().volume });
}

/** Mute stops the agent's mic on the line (the customer hears silence); the line itself stays up. */
export function setPhoneMuted(muted: boolean) {
  if (!call || !call.isEstablished()) { set({ muted: false }); return; }
  if (muted) call.mute({ audio: true }); else call.unmute({ audio: true });
  set({ muted, level: muted ? 0 : useGalaxyPhone.getState().level });
}

export function setPhoneVolume(volume: number) {
  const v = Math.max(0, Math.min(1, volume));
  if (speaker) speaker.volume = v;
  set({ volume: v });
}

/**
 * Put the Headset panel's picks on the call now: the speaker switches at once, the microphone is swapped on the live
 * line (a mute stays a mute). Resolves false when there is no Galaxy phone call to apply them to.
 */
export async function applyPhoneDevices(): Promise<{ mic: boolean; speaker: boolean } | null> {
  const session = call;
  if (!session || !session.isEstablished()) return null;
  const spk = await applySpeaker();
  let mic = false;
  try {
    const sender = session.connection?.getSenders().find((s) => s.track?.kind === "audio");
    if (sender) {
      const fresh = await navigator.mediaDevices.getUserMedia({ audio: micConstraints() });
      const track = fresh.getAudioTracks()[0];
      if (track && call === session) {
        const old = sender.track;
        track.enabled = !useGalaxyPhone.getState().muted;
        await sender.replaceTrack(track);
        old?.stop();
        startMeter(session);
        mic = true;
      } else fresh.getTracks().forEach((t) => t.stop());
    }
  } catch {
    mic = false; // empty-catch-allow:mic-swap-failed-keeps-old-mic
  }
  return { mic, speaker: spk };
}

/** True while this tab's phone is connected to the dialer (the agent can hear and be heard). */
export const phoneOnLine = () => useGalaxyPhone.getState().status === "oncall";
