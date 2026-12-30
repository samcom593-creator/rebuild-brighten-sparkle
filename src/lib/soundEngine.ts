import { isSoundEnabled, subscribeSoundPreference } from "@/lib/soundPreference";

export type SoundType = "success" | "error" | "whoosh" | "click" | "celebrate" | "pop" | "tick" | "chime" | "fanfare" | "deal" | "share";
export type SoundReadiness = "locked" | "ready" | "unavailable";

type Note = { freq: number; to?: number; at?: number; dur: number; type?: OscillatorType; gain?: number };
type Voice = { source: AudioScheduledSourceNode; gain: GainNode; extras: AudioNode[]; kind?: SoundType };

let context: AudioContext | null = null;
let resumePending: Promise<boolean> | null = null;
let audioWarmup: Promise<void> | null = null;
let soundSession = 0; // moves on at the last unmount, so a tap still waiting on the warm-up cannot open sound afterwards
let gestureUsers = 0;
let removeGestures: (() => void) | null = null;
let removePreference: (() => void) | null = null;
const voices = new Set<Voice>();
const announcerCalls = {
  deal: ["GOOOOAL! He scores!", "GOAL! What a finish!", "He shoots, he scores!"],
  share: ["What an assist! Shared deal!", "Teamwork! Shared deal!", "Assist and the score!"],
} as const;
const lastCall = { deal: -1, share: -1 };
let dealAnnouncement: SpeechSynthesisUtterance | null = null;
let announcementKind: "deal" | "share" | null = null;
const listeners = new Set<() => void>();

function audioConstructor(): typeof AudioContext | undefined {
  if (typeof window === "undefined") return undefined;
  return window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
}

export function getSoundReadiness(): SoundReadiness {
  if (!audioConstructor()) return "unavailable";
  return context?.state === "running" ? "ready" : "locked";
}

export function subscribeSoundReadiness(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => { listeners.delete(onChange); };
}

function notifyReadiness(): void {
  listeners.forEach((listener) => listener());
}

function release(voice: Voice): void {
  voices.delete(voice);
  voice.source.onended = null;
  voice.source.disconnect();
  voice.gain.disconnect();
  voice.extras.forEach((node) => node.disconnect());
}

/** Mute also stops a cheer already in progress; scheduled notes cannot survive a suspension. */
export function stopSoundEffects(kind?: SoundType): void {
  if (dealAnnouncement && (!kind || kind === announcementKind)) {
    dealAnnouncement = null;
    announcementKind = null;
    window.speechSynthesis.cancel();
  }
  for (const voice of voices) {
    if (kind && voice.kind !== kind) continue;
    voice.gain.gain.cancelScheduledValues(0);
    voice.gain.gain.setValueAtTime(0, context?.currentTime ?? 0);
    try { voice.source.stop(); } catch { /* already ended */ } // empty-catch-allow:audio-node-already-ended
    release(voice);
  }
}

function watchPreference(): void {
  if (removePreference) return;
  removePreference = subscribeSoundPreference(() => {
    if (!isSoundEnabled()) stopSoundEffects();
    notifyReadiness();
  });
}

function ensureContext(): AudioContext | null {
  const Ctor = audioConstructor();
  if (!Ctor) return null;
  if (!context || context.state === "closed") {
    const created = new Ctor();
    context = created;
    created.onstatechange = () => {
      if (context !== created) return;
      if (created.state !== "running") stopSoundEffects();
      notifyReadiness();
    };
  }
  watchPreference();
  return context;
}

/**
 * In Chromium the first `new AudioContext()` waits for the audio service to start, and the page is frozen until it does:
 * 1 to 2 seconds of the agent's first tap on a Chromebook. Asking for the device list starts the same service in the
 * background (no permission prompt). Other browsers need the context opened inside the tap, so they skip this.
 */
function warmUpAudio(): Promise<void> | null {
  if (context || typeof navigator === "undefined" || !("userAgentData" in navigator) || !navigator.mediaDevices?.enumerateDevices) return null;
  audioWarmup ??= Promise.race([
    navigator.mediaDevices.enumerateDevices().then(() => undefined, () => undefined),
    new Promise<void>((resolve) => { setTimeout(resolve, 8000); }),
  ]);
  return audioWarmup;
}

function hasActiveGesture(): boolean {
  return typeof navigator !== "undefined" && navigator.userActivation?.isActive === true;
}

/** Call during a real tap/key press. Unlocking is silent and never replays an earlier event. */
export async function unlockSoundFromGesture(event?: Event): Promise<boolean> {
  if (!isSoundEnabled() || (event ? !event.isTrusted : !hasActiveGesture())) return false;
  try {
    const warming = audioConstructor() ? warmUpAudio() : null;
    if (warming) {
      const session = soundSession;
      await warming;
      if (session !== soundSession || !isSoundEnabled()) return false;
    }
    const ctx = ensureContext();
    if (!ctx) return false;
    if (ctx.state === "running") {
      notifyReadiness();
      return true;
    }
    if (!resumePending) {
      const pending = ctx.resume().then(() => {
        notifyReadiness();
        return context === ctx && ctx.state === "running" && isSoundEnabled();
      }).catch(() => false).finally(() => { if (resumePending === pending) resumePending = null; });
      resumePending = pending;
    }
    return await resumePending;
  } catch {
    return false; // Audio is optional; browser/device denial never interrupts the workflow.
  }
}

/** Ref-counted because the authenticated provider and both responsive sound controls mount it. */
export function registerSoundGestures(): () => void {
  if (typeof window === "undefined") return () => undefined;
  gestureUsers += 1;
  if (!removeGestures) {
    watchPreference();
    const unlock = (event: Event) => { void unlockSoundFromGesture(event); };
    const onVisibility = () => { if (document.visibilityState === "hidden") stopSoundEffects(); };
    window.addEventListener("pointerdown", unlock, { capture: true, passive: true });
    window.addEventListener("touchend", unlock, { capture: true, passive: true });
    window.addEventListener("keydown", unlock, { capture: true });
    document.addEventListener("visibilitychange", onVisibility);
    removeGestures = () => {
      window.removeEventListener("pointerdown", unlock, true);
      window.removeEventListener("touchend", unlock, true);
      window.removeEventListener("keydown", unlock, true);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }
  let registered = true;
  return () => {
    if (!registered) return;
    registered = false;
    gestureUsers -= 1;
    if (gestureUsers !== 0) return;
    removeGestures?.();
    removeGestures = null;
    removePreference?.();
    removePreference = null;
    stopSoundEffects();
    soundSession += 1;
    const previous = context;
    context = null;
    resumePending = null;
    if (previous) {
      previous.onstatechange = null;
      // empty-catch-allow:optional-audio-context-already-closed
      void previous.close().catch(() => undefined);
    }
    notifyReadiness();
  };
}

function schedule(ctx: AudioContext, source: AudioScheduledSourceNode, at: number, duration: number, peak: number, extras: AudioNode[] = [], kind?: SoundType): void {
  const gain = ctx.createGain();
  const start = ctx.currentTime + at;
  const end = start + duration;
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(peak, start + Math.min(0.02, duration / 3));
  gain.gain.exponentialRampToValueAtTime(0.0001, end);
  if (extras.length) {
    source.connect(extras[0]);
    extras.forEach((node, index) => node.connect(extras[index + 1] ?? gain));
  } else source.connect(gain);
  gain.connect(ctx.destination);
  const voice = { source, gain, extras, kind };
  voices.add(voice);
  source.onended = () => release(voice);
  source.start(start);
  source.stop(end + 0.02);
}

function playNotes(ctx: AudioContext, notes: Note[], kind?: SoundType): void {
  for (const note of notes) {
    const oscillator = ctx.createOscillator();
    const start = ctx.currentTime + (note.at ?? 0);
    oscillator.type = note.type ?? "sine";
    oscillator.frequency.setValueAtTime(note.freq, start);
    if (note.to) oscillator.frequency.exponentialRampToValueAtTime(note.to, start + note.dur);
    schedule(ctx, oscillator, note.at ?? 0, note.dur, note.gain ?? 0.1, [], kind);
  }
}

const RECIPES: Record<Exclude<SoundType, "deal" | "share">, Note[]> = {
  pop: [{ freq: 420, to: 920, dur: 0.1, gain: 0.12 }, { freq: 1800, dur: 0.035, at: 0.01, type: "triangle", gain: 0.03 }],
  tick: [{ freq: 1500, dur: 0.035, type: "triangle", gain: 0.05 }],
  click: [{ freq: 800, dur: 0.05, gain: 0.08 }],
  chime: [{ freq: 659.25, dur: 0.36, gain: 0.1 }, { freq: 987.77, dur: 0.42, at: 0.11, gain: 0.09 }],
  success: [{ freq: 523.25, dur: 0.16, gain: 0.1 }, { freq: 659.25, dur: 0.16, at: 0.1, gain: 0.1 }, { freq: 783.99, dur: 0.24, at: 0.2, gain: 0.12 }],
  fanfare: [{ freq: 523.25, dur: 0.12, gain: 0.1 }, { freq: 659.25, dur: 0.12, at: 0.09, gain: 0.1 }, { freq: 783.99, dur: 0.12, at: 0.18, gain: 0.1 }, { freq: 1046.5, dur: 0.46, at: 0.27, gain: 0.13 }, { freq: 1318.5, dur: 0.4, at: 0.33, gain: 0.05 }],
  celebrate: [],
  whoosh: [{ freq: 800, to: 200, dur: 0.16, gain: 0.07 }],
  error: [{ freq: 330, dur: 0.14, gain: 0.07 }, { freq: 262, dur: 0.22, at: 0.13, gain: 0.06 }],
};
RECIPES.celebrate = RECIPES.fanfare;

function announce(kind: "deal" | "share"): void {
  const speech = window.speechSynthesis;
  if (!speech || typeof window.SpeechSynthesisUtterance !== "function" || speech.speaking || speech.pending) return;
  const lines = announcerCalls[kind];
  lastCall[kind] = (lastCall[kind] + 1) % lines.length;
  const call = new SpeechSynthesisUtterance(lines[lastCall[kind]]);
  call.rate = kind === "deal" ? 0.9 : 1;
  call.pitch = kind === "deal" ? 1.05 : 1.25;
  call.volume = 0.9;
  const finished = () => { if (dealAnnouncement === call) { dealAnnouncement = null; announcementKind = null; } };
  call.onend = finished;
  call.onerror = finished;
  dealAnnouncement = call;
  announcementKind = kind;
  speech.speak(call);
}

function noise(ctx: AudioContext, seconds: number): AudioBuffer {
  const buffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * seconds), ctx.sampleRate);
  const samples = buffer.getChannelData(0);
  for (let index = 0; index < samples.length; index += 1) samples[index] = Math.random() * 2 - 1;
  return buffer;
}

/** Shared deal: a high-five double clap, a bright rising assist run, a crowd swell and its own call. */
function playShareCheer(ctx: AudioContext): void {
  const clap = noise(ctx, 0.12);
  for (const at of [0, 0.16]) {
    const source = ctx.createBufferSource();
    source.buffer = clap;
    const filter = ctx.createBiquadFilter();
    filter.type = "highpass";
    filter.frequency.value = 1500;
    schedule(ctx, source, at, 0.09, 0.22, [filter], "share");
  }
  playNotes(ctx, [392, 493.88, 587.33, 783.99, 987.77].map((freq, i) => ({ freq, at: 0.3 + i * 0.08, dur: 0.18, type: "square" as OscillatorType, gain: 0.035 })), "share");
  playNotes(ctx, [
    { freq: 1174.66, at: 0.72, dur: 0.7, type: "triangle", gain: 0.06 },
    { freq: 1567.98, at: 0.72, dur: 0.7, type: "sine", gain: 0.03 },
  ], "share");
  const crowd = noise(ctx, 0.4);
  for (let i = 0; i < 6; i += 1) {
    const source = ctx.createBufferSource();
    source.buffer = crowd;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = 1100;
    filter.Q.value = 0.7;
    schedule(ctx, source, 0.5 + i * 0.34, 0.36, 0.05 + 0.03 * Math.sin((i / 5) * Math.PI), [filter], "share");
  }
  announce("share");
}

/** Synthesized crowd, percussion and a short announcer call. */
function playDealCheer(ctx: AudioContext): void {
  playNotes(ctx, RECIPES.pop, "deal");
  playNotes(ctx, [
    { freq: 115, to: 49, dur: 0.24, type: "sine", gain: 0.19 },
    { freq: 450, to: 760, at: 0.1, dur: 0.22, type: "triangle", gain: 0.03 },
    { freq: 520, to: 930, at: 0.38, dur: 0.36, type: "triangle", gain: 0.025 },
  ], "deal");
  playNotes(ctx, [
    { freq: 260, to: 540, at: 0.1, dur: 0.65, type: "triangle", gain: 0.035 },
    { freq: 330, to: 690, at: 0.18, dur: 0.75, type: "triangle", gain: 0.03 },
    { freq: 420, to: 820, at: 0.24, dur: 0.6, type: "sine", gain: 0.035 },
  ], "deal");
  // Air horn: two detuned saws, the stadium signature of a goal (Sam, 2026-12-08: "GOAL, he scores").
  playNotes(ctx, [
    { freq: 233, to: 229, at: 0.05, dur: 0.9, type: "sawtooth", gain: 0.03 },
    { freq: 236, to: 231, at: 0.05, dur: 0.9, type: "sawtooth", gain: 0.03 },
    { freq: 233, to: 229, at: 1.15, dur: 1.2, type: "sawtooth", gain: 0.03 },
    { freq: 236, to: 231, at: 1.15, dur: 1.2, type: "sawtooth", gain: 0.03 },
  ], "deal");
  const buffer = noise(ctx, 0.4);
  for (const at of [0, ...Array.from({ length: 24 }, (_, i) => 0.12 + i * 0.34)]) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const filter = ctx.createBiquadFilter();
    filter.type = "bandpass";
    filter.frequency.value = at === 0 ? 2100 : 1300;
    filter.Q.value = 0.7;
    schedule(ctx, source, at, at === 0 ? 0.06 : 0.36, at === 0 ? 0.15 : 0.05 + 0.05 * Math.sin(Math.min(at, 8.2) / 8.2 * Math.PI), [filter], "deal");
  }
  announce("deal");
}

/** A blocked or suspended context drops the event. It never queues sound for a later tap. */
export function playSoundEffect(kind: SoundType): void {
  if (!isSoundEnabled() || (typeof document !== "undefined" && document.visibilityState === "hidden")) return;
  try {
    if ((!context || context.state !== "running") && hasActiveGesture()) void unlockSoundFromGesture();
    const ctx = context;
    // The stadium cheer schedules ~37 voices over 8 s (2026-12-08); the cap keeps a run of wins from piling up unbounded.
    if (!ctx || ctx.state !== "running" || voices.size > 120) return;
    if (kind === "deal") playDealCheer(ctx);
    else if (kind === "share") playShareCheer(ctx);
    else playNotes(ctx, RECIPES[kind], kind);
  } catch {
    stopSoundEffects(); // An unavailable audio device must never fail a saved action.
  }
}
