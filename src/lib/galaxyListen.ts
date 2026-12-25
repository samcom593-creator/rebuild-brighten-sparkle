import { create } from "zustand";
import type { UA } from "jssip/lib/UA";
import type { RTCSession } from "jssip/lib/RTCSession";
import { supabase } from "@/integrations/supabase/client";
import { blockDeploymentRefreshWhile } from "@/lib/deploymentRefresh";
import { PHONE_HOST, PHONE_SOCKET, micConstraints, routeToSavedSpeaker } from "@/lib/galaxyPhone";

/**
 * The supervisor's listen phone (Sam, 2026-12-11: "live join a call and listen to everything ... take over the call").
 * Its own dialer extension, signed in from this page, never the seat's own phone: listening never touches the
 * supervisor's own dialer line. The dialer rings it into an agent's call (listen or talk) or into the call itself as a
 * three-way (take over). It answers by itself. Held outside React so it survives the dialog closing.
 */
export type ListenMode = "listen" | "talk" | "takeover";
export type ListenStatus = "off" | "starting" | "ringing" | "on" | "failed";
export type ListenTarget = { dialerUser: string; name: string; state: string | null };

type ListenState = {
  status: ListenStatus;
  mode: ListenMode | null;
  target: ListenTarget | null;
  /** After a take over: the agent has stepped off and the supervisor has the caller. */
  tookOver: boolean;
  /** A rep rung into the call, by name, until they are handed the caller or dropped. */
  rep: string | null;
  muted: boolean;
  error: string | null;
};

const initial: ListenState = { status: "off", mode: null, target: null, tookOver: false, rep: null, muted: false, error: null };
export const useGalaxyListen = create<ListenState>(() => ({ ...initial }));
const set = (patch: Partial<ListenState>) => useGalaxyListen.setState(patch);

// A site update or missing-chunk recovery must never reload the page while the supervisor is joining or on a call: after
// a take over that reload hangs up on the customer. Same guard the agent's own line uses.
blockDeploymentRefreshWhile(() => {
  const { status } = useGalaxyListen.getState();
  return status === "starting" || status === "ringing" || status === "on";
});

type Action = "phone" | "listen" | "talk" | "take_over" | "ring_rep" | "remove_agent" | "drop_rep";
type Answer = { ok: boolean; message?: string; ext?: string; secret?: string; fresh?: boolean; ringing?: string };

async function order(action: Action, extra: Record<string, string> = {}): Promise<Answer> {
  const { data, error } = await supabase.functions.invoke("dialer-supervise", { body: { action, ...extra } });
  if (error) {
    let message = "That did not reach the dialer. Try again.";
    try {
      const body = await (error as { context?: Response }).context?.json();
      if (body?.error?.message) message = body.error.message;
    } catch { /* empty-catch-allow:error-body-unreadable */ }
    return { ok: false, message };
  }
  return (data ?? { ok: false }) as Answer;
}

let ua: UA | null = null;
let call: RTCSession | null = null;
let speaker: HTMLAudioElement | null = null;
/** What the next ring from the dialer is for. A ring nobody asked for is turned away. */
let expecting: ListenMode | null = null;
let phoneReady: Promise<boolean> | null = null;

function play(stream: MediaStream) {
  if (!speaker) { speaker = new Audio(); speaker.autoplay = true; }
  // The speaker picked in the Headset panel, not the system default.
  void routeToSavedSpeaker(speaker);
  speaker.srcObject = stream;
  void speaker.play().catch(() => undefined); // empty-catch-allow:autoplay-retried-on-next-track
}

function hangUpLeg() {
  const c = call;
  call = null;
  try { if (c && !c.isEnded()) c.terminate(); } catch { /* empty-catch-allow:already-ended */ }
}

function answer(session: RTCSession, mode: ListenMode) {
  call = session;
  const target = useGalaxyListen.getState().target;
  session.on("peerconnection", ({ peerconnection }) => {
    peerconnection.addEventListener("track", (ev: RTCTrackEvent) => { if (call === session && ev.streams[0]) play(ev.streams[0]); });
  });
  session.on("confirmed", () => {
    if (call !== session) return;
    // Listen only: the mic is closed here too, so nothing from this side can ever reach the call.
    if (mode === "listen") session.mute({ audio: true });
    set({ status: "on", muted: mode === "listen", error: null });
    // Take over: the supervisor is on the call now, so the agent steps off and the caller stays with them.
    if (mode === "takeover" && target) {
      void order("remove_agent", { dialer_user: target.dialerUser }).then((r) => {
        if (call !== session) return;
        if (r.ok) set({ tookOver: true });
        else set({ error: r.message ?? "The agent could not be taken off the call. You are on a three-way with them." });
      });
    }
  });
  const ended = () => {
    if (call !== session) return;
    call = null;
    set({ ...initial, error: useGalaxyListen.getState().error });
  };
  session.on("ended", ended);
  session.on("failed", ended);
  session.answer({ mediaConstraints: { audio: micConstraints(), video: false }, pcConfig: { iceServers: [] } });
}

/** Sign the listen phone in (made on the dialer the first time). Resolves true once the dialer accepts it. */
function ensurePhone(): Promise<boolean> {
  if (ua?.isRegistered()) return Promise.resolve(true);
  if (phoneReady) return phoneReady;
  phoneReady = (async () => {
    const creds = await order("phone");
    if (!creds.ok || !creds.ext || !creds.secret) { set({ error: creds.message ?? "Your listen phone did not load." }); return false; }
    try {
      const probe = await navigator.mediaDevices.getUserMedia({ audio: true });
      probe.getTracks().forEach((t) => t.stop());
    } catch {
      set({ error: "The browser is blocking the microphone. Allow it for this site, then try again." });
      return false;
    }
    const JsSIP = await import("jssip");
    return await new Promise<boolean>((resolve) => {
      let settled = false;
      const finish = (ok: boolean) => { if (!settled) { settled = true; resolve(ok); } };
      const phone = new JsSIP.UA({
        sockets: [new JsSIP.WebSocketInterface(PHONE_SOCKET)],
        uri: `sip:${creds.ext}@${PHONE_HOST}`,
        password: creds.secret,
        register: true,
        session_timers: false,
        register_expires: 300,
        user_agent: "Galaxy listen phone",
      });
      ua = phone;
      phone.on("registered", () => finish(true));
      phone.on("registrationFailed", () => {
        set({ error: creds.fresh ? "Your listen phone is being set up. Try again in a minute." : "The dialer refused your listen phone. Try again." });
        finish(false);
      });
      phone.on("newRTCSession", ({ session, originator }: { session: RTCSession; originator: string }) => {
        if (originator !== "remote") return;
        const mode = expecting;
        if (!mode || (call && !call.isEnded())) { session.terminate({ status_code: 486 }); return; }
        expecting = null;
        answer(session, mode);
      });
      phone.start();
      window.setTimeout(() => {
        if (settled) return;
        set({ error: creds.fresh ? "Your listen phone is being set up. Try again in a minute." : "The listen phone could not reach the dialer." });
        finish(false);
      }, 15_000);
    });
  })();
  void phoneReady.then((ok) => {
    if (!ok) { try { ua?.stop(); } catch { /* empty-catch-allow:already-stopped */ } ua = null; }
    phoneReady = null;
  });
  return phoneReady;
}

/**
 * Listen to (or talk into) an agent's call, or take it over. Anything already on the listen phone is hung up first.
 * Take over rings the listen phone into the call as a three-way; once it is on, the agent is stepped off by itself.
 */
export async function joinCall(target: ListenTarget, mode: ListenMode): Promise<void> {
  hangUpLeg();
  set({ status: "starting", mode, target, tookOver: false, rep: null, muted: false, error: null });
  if (!(await ensurePhone())) { set({ status: "failed", mode: null }); return; }
  expecting = mode;
  set({ status: "ringing" });
  const r = await order(mode === "takeover" ? "take_over" : mode, { dialer_user: target.dialerUser });
  if (!r.ok) {
    expecting = null;
    set({ status: "failed", mode: null, error: r.message ?? "The dialer did not connect you." });
    return;
  }
  // The ring comes within seconds. One that never comes is not left spinning.
  window.setTimeout(() => {
    if (expecting === mode && useGalaxyListen.getState().status === "ringing") {
      expecting = null;
      set({ status: "failed", mode: null, error: "The dialer did not ring you in. Is the agent still on the call?" });
    }
  }, 20_000);
}

/** Ring a rep's cell into the agent's call. The agent stays on until "Hand off". */
export async function ringRep(target: ListenTarget, rep: { agentId: string; name: string }): Promise<boolean> {
  const r = await order("ring_rep", { dialer_user: target.dialerUser, rep_agent_id: rep.agentId });
  if (!r.ok) { set({ error: r.message ?? "The rep was not rung in." }); return false; }
  set({ rep: r.ringing ?? rep.name, error: null });
  return true;
}

/** The rep has the caller: the agent steps off. */
export async function handOffToRep(target: ListenTarget): Promise<boolean> {
  const r = await order("remove_agent", { dialer_user: target.dialerUser });
  if (!r.ok) { set({ error: r.message ?? "The hand off did not go through." }); return false; }
  set({ rep: null, error: null });
  return true;
}

/** Hang up the rep that was rung in; the agent keeps the caller. */
export async function dropRep(target: ListenTarget): Promise<boolean> {
  const r = await order("drop_rep", { dialer_user: target.dialerUser });
  if (!r.ok) { set({ error: r.message ?? "The rep was not dropped." }); return false; }
  set({ rep: null, error: null });
  return true;
}

/** Talking (or after a take over): the supervisor's mic on or off. Listening always stays muted. */
export function setListenMuted(muted: boolean) {
  const { mode } = useGalaxyListen.getState();
  if (!call || !call.isEstablished() || mode === "listen") return;
  if (muted) call.mute({ audio: true }); else call.unmute({ audio: true });
  set({ muted });
}

/** Leave the call (after a take over this hangs up on the caller). */
export function leaveCall() {
  expecting = null;
  hangUpLeg();
  set({ ...initial });
}

/** Whether leaving would hang up on a caller the supervisor has taken over. */
export const holdingCaller = () => { const s = useGalaxyListen.getState(); return s.status === "on" && s.mode === "takeover"; };
