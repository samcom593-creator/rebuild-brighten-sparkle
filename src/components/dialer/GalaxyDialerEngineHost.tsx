import { isDialerOwner } from "@/lib/samOnly";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Loader2 } from "lucide-react";
import { GalaxyCallScreen } from "@/components/dialer/GalaxyCallScreen";
import { GalaxyCallScreenBoundary } from "@/components/dialer/GalaxyCallScreenBoundary";
import "@/styles/galaxy-dialer-more.css";
import { useAgentIdentity } from "@/hooks/useAgentIdentity";
import { useAuth } from "@/hooks/useAuth";
import { useQuietLineMover } from "@/hooks/useQuietLineMover";
import { blockDeploymentRefreshWhile } from "@/lib/deploymentRefresh";
import { DIALER_COMMAND_TIMEOUT_MS, DIALER_FRAME_ALLOW, POOL_CAMPAIGN, dialerLoginFields, leadsNote, postDialerLogin, sendDialerCommand, spokenName, withTimeout } from "@/lib/galaxyDialer";
import { DIALER_PATH, useDialerEngine } from "@/lib/galaxyDialerEngine";
import { bounceNote, callStillLive, hostView, phoneMayRing, seatCheckEndsLine } from "@/lib/galaxyDialerLine";
import { DIALER_SESSION_KEY, MY_DIALER_LEADS_KEY, loadDialerSession, loadMyDialerLeads, reportPhoneFailed } from "@/lib/galaxyDialerQueries";
import { type PhoneCreds, startPhone, stopPhone, useGalaxyPhone } from "@/lib/galaxyPhone";

const FRAME_NAME = "galaxy-dialer-frame";
const OWNER_HI_ORDER = ["GXHIVET", "GXHIBEN", "GXHIFEX"] as const;

type Box = { top: number; left: number; width: number; height: number };

/**
 * Where the dialer page's stage sits, in page coordinates, checked every frame while that page is open: banners and
 * panels above it come and go, and the line has to sit exactly over it.
 */
function useSlotBox(slot: HTMLElement | null): Box | null {
  const [box, setBox] = useState<Box | null>(null);
  useLayoutEffect(() => {
    if (!slot) { setBox(null); return; }
    let raf = 0;
    let last: Box | null = null;
    const read = () => {
      const r = slot.getBoundingClientRect();
      const next = { top: Math.round(r.top + window.scrollY), left: Math.round(r.left + window.scrollX), width: Math.round(r.width), height: Math.round(r.height) };
      if (!last || next.top !== last.top || next.left !== last.left || next.width !== last.width || next.height !== last.height) {
        last = next;
        setBox(next);
      }
      raf = window.requestAnimationFrame(read);
    };
    read();
    return () => window.cancelAnimationFrame(raf);
  }, [slot]);
  return box;
}

/**
 * The phone and the call screen, mounted once above every page (MP-311). The frame is never moved in the page, since a
 * moved frame reloads and drops the call. Only its box changes: over the dialer page's stage there, a bar in the
 * corner everywhere else.
 */
export default function GalaxyDialerEngineHost() {
  const run = useDialerEngine((s) => s.run);
  const slot = useDialerEngine((s) => s.slot);
  const engineShown = useDialerEngine((s) => s.engineShown);
  const callStatus = useDialerEngine((s) => s.callStatus);
  const { restart, bounce, handOver, showEngine, askHeadset } = useDialerEngine.getState();
  const { user, isAdmin } = useAuth();
  const me = useAgentIdentity();
  const navigate = useNavigate();
  const meta = (user?.user_metadata ?? {}) as Record<string, unknown>;
  const agentName = spokenName(me.identity?.status === "resolved" ? me.identity.row.display_name : null, meta.full_name, meta.name, meta.first_name);

  // The seat check is the only thing between Start and the line. If the read never answers, it fails the start
  // check instead of holding the stage on "Connecting your line" forever.
  const session = useQuery({ queryKey: [...DIALER_SESSION_KEY, user?.id], queryFn: () => withTimeout(loadDialerSession(), DIALER_COMMAND_TIMEOUT_MS, "The dialer seat check did not answer in time."), enabled: !!run && !!user && run.userId === user.id, refetchInterval: 60_000, staleTime: 0, retry: 1 });
  const data = session.data;
  const leads = useQuery({ queryKey: [...MY_DIALER_LEADS_KEY, user?.id], queryFn: loadMyDialerLeads, enabled: !!run && !!data?.ok, refetchInterval: 60_000, staleTime: 30_000, retry: 1 });

  // The seat is read again on every Start: the Galaxy phone is switched per seat, and the site and the dialer must agree
  // on which phone answers. Each new line waits for a successful current seat check.
  const runRound = run?.round ?? null;
  const refetchSession = session.refetch;
  useEffect(() => { if (runRound !== null) void refetchSession(); }, [runRound, refetchSession]);
  const fresh = !!run && user?.id === run.userId && !session.isError && session.dataUpdatedAt >= run.at;

  // The sign-in this line was started with. Held for the whole line, so a later refresh of the seat can never pull the
  // frame (and the call in it) out from under the agent.
  const [line, setLine] = useState<{ round: number; login: string; pass: string; phone: PhoneCreds | null } | null>(null);
  useEffect(() => {
    if (run && fresh && data?.ok && data.campaigns.includes(run.campaign) && line?.round !== run.round) setLine({ round: run.round, login: data.login, pass: data.pass, phone: data.phone ?? null });
  }, [run, fresh, data, line?.round]);
  // On a call while the status cannot be read (signed out, reads failing) still counts as on a call: held across renders.
  const [heldLive, setHeldLive] = useState(false);
  const callLive = !!run && callStillLive(heldLive, callStatus);
  if (callLive !== heldLive) setHeldLive(callLive);
  const view = hostView({ runRound: run?.round ?? null, runUserId: run?.userId ?? null, lineRound: line?.round ?? null, userId: user?.id ?? null, callLive });
  const on = view === "line";
  // The office normally chooses its own lines. Honor the owner's explicit Hawaii
  // sequence only while this exact assignment is active and only when a pool empties.
  const ownerOrder = isDialerOwner(user?.id, isAdmin) && data?.ok &&
    data.campaigns.join(",") === OWNER_HI_ORDER.join(",") ? OWNER_HI_ORDER : undefined;
  const posOnly = useDialerEngine(s => s.posOnly);
  useQuietLineMover(run, on && !!user && !posOnly ? line : null, !posOnly, ownerOrder);
  useEffect(() => {
    if (!run) return;
    // A campaign can be revoked between the page's preflight and the engine's fresh check: never sign into it. A seat
    // switched off (ok false) closes the line, but never during a call: it closes as soon as the call is over.
    const revokedBeforeStart = !!(fresh && data?.ok && line?.round !== run.round && !data.campaigns.includes(run.campaign));
    const startCheckFailed = line?.round !== run.round && session.isError && !session.isFetching && session.errorUpdatedAt >= run.at;
    if (!seatCheckEndsLine({ revokedBeforeStart, startCheckFailed, seatOff: data?.ok === false, callLive })) return;
    const note = bounceNote({ revokedBeforeStart, startCheckFailed });
    if (note) bounce(note); else restart();
  }, [run, data, line, fresh, session.isError, session.isFetching, session.errorUpdatedAt, callLive, restart, bounce]);

  // Someone else signed in on this browser: the line ends at once. A sign-out alone (or a failed token refresh, which
  // looks the same) keeps the frame and the call screen while a call is live, since the call in the frame does not need
  // the site sign-in. With no call live it closes them, and the same agent signing back in brings up a fresh frame.
  useEffect(() => { if (run && user && user.id !== run.userId) restart(); }, [run, user, restart]);

  // Sam, 2026-12-10: a site update reloaded Jontay's tab in the middle of a sale and the call dropped. While the line is
  // open, no update, stale-build heal or missing-chunk recovery may reload the page, and closing the tab asks first.
  useEffect(() => {
    if (!run) return;
    const release = blockDeploymentRefreshWhile(() => true);
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", ask);
    return () => { release(); window.removeEventListener("beforeunload", ask); };
  }, [run]);

  // Sam 2026-12-10, "audio not working for people": two tabs are two phones on one headset and the agent hears their own
  // voice come back. The tab that started last keeps the phone; any other tab lets its phone go and says so.
  const round = run?.round ?? null;
  useEffect(() => {
    if (round === null || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("galaxy-dialer-phone");
    const mine = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    channel.onmessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; from?: string } | null;
      if (msg?.type === "phone-started" && msg.from !== mine) handOver();
    };
    channel.postMessage({ type: "phone-started", from: mine });
    return () => channel.close();
  }, [round, handOver]);

  const box = useSlotBox(slot);
  const docked = !slot;
  const [full, setFull] = useState(() => typeof document !== "undefined" && !!document.fullscreenElement);
  useEffect(() => {
    const onChange = () => setFull(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);

  // Galaxy phone (Sam 12-10, "how does the dialer not have a mute button"): the seat's phone signs in from this page
  // before the dialer does, so the dialer has a phone to ring. A phone that will not connect sends the seat back to the
  // dialer's own phone (the Mac switches it within a minute) and the call screen says to Start again.
  // A closed dialer session (offline) or one in trouble (problem) keeps no phone signed in and never asks to be rung.
  const phone = on && phoneMayRing(callStatus) ? line?.phone ?? null : null;
  const [phoneReady, setPhoneReady] = useState<number | null>(null);
  useEffect(() => {
    if (!phone || runRound === null) return;
    let live = true;
    void startPhone(phone).then((r) => {
      if (!live) return;
      if (r === "ready") setPhoneReady(runRound);
      else if (r === "failed") {
        void reportPhoneFailed(useGalaxyPhone.getState().error ?? "failed").then((switched) => {
          if (live && switched) useGalaxyPhone.setState({ error: "The phone would not connect, so your seat is moving to the backup phone. Press Start again in a minute." });
        });
      }
    });
    return () => { live = false; stopPhone(); };
  }, [phone, runRound]);

  // Sign in once the frame is in place (and the Galaxy phone is signed in). The form is built, posted and removed in one step.
  const frameRef = useRef<HTMLIFrameElement>(null);
  const postedFor = useRef<number | null>(null);
  const [postedRound, setPostedRound] = useState<number | null>(null);
  // The frame went away with the line still held (signed out with no call live): the next frame is new and blank, so
  // it signs in again once it is back.
  useEffect(() => {
    if (on) return;
    postedFor.current = null;
    setPostedRound(null);
    setPhoneReady(null);
  }, [on]);
  useEffect(() => {
    if (!on || !run || !line || postedFor.current === run.round || !frameRef.current || (slot && !box)) return;
    if (phone && phoneReady !== run.round) return;
    postedFor.current = run.round;
    const r = frameRef.current.getBoundingClientRect();
    postDialerLogin(FRAME_NAME, dialerLoginFields(line, run.campaign, { width: r.width, height: r.height }));
    setPostedRound(run.round);
  }, [on, run, line, slot, box, phone, phoneReady]);

  // The dialer rings a Galaxy phone only when asked: ask every 3 seconds after sign-in until it is on the line (asks
  // before the sign-in finishes are turned away by the dialer), and again when the line drops (at most 3 times in 2 min).
  const answered = useGalaxyPhone((s) => s.answered);
  const drops = useGalaxyPhone((s) => s.drops);
  useEffect(() => {
    if (!phone || !line || postedRound === null || postedRound !== runRound || answered > 0) return;
    let tries = 0;
    const id = window.setInterval(() => {
      const st = useGalaxyPhone.getState();
      if (st.answered > 0 || st.status === "oncall" || st.status === "ringing" || ++tries > 20) { window.clearInterval(id); return; }
      if (st.status === "ready" && phoneMayRing(useDialerEngine.getState().callStatus)) void sendDialerCommand(line, { fn: "ring_phone" });
    }, 3000);
    return () => window.clearInterval(id);
  }, [phone, line, postedRound, runRound, answered]);
  const dropRings = useRef<number[]>([]);
  useEffect(() => {
    if (!phone || !line || drops === 0) return;
    const now = Date.now();
    dropRings.current = dropRings.current.filter((t) => now - t < 120_000);
    if (dropRings.current.length >= 3) return;
    dropRings.current.push(now);
    const t = window.setTimeout(() => {
      if (useGalaxyPhone.getState().status === "ready" && phoneMayRing(useDialerEngine.getState().callStatus)) void sendDialerCommand(line, { fn: "ring_phone" });
    }, 2500);
    return () => window.clearTimeout(t);
  }, [phone, line, drops]);

  // Phones: the docked bar sits over the bottom of every page, so the page is padded by its height (galaxy-dialer-more.css).
  const dockRef = useRef<HTMLDivElement>(null);
  const dockShown = on && docked;
  useLayoutEffect(() => {
    const el = dockRef.current;
    if (!dockShown || !el) return;
    const root = document.documentElement;
    const write = () => root.style.setProperty("--gde-dock-h", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    write();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(write);
    watch?.observe(el);
    return () => { watch?.disconnect(); root.style.removeProperty("--gde-dock-h"); };
  }, [dockShown]);

  const style: CSSProperties | undefined = !docked && box ? { top: box.top, left: box.left, width: box.width, height: box.height } : undefined;
  // Between Start and the seat check the stage says so, instead of sitting empty.
  if (view === "connecting" && run && !docked && box) {
    return createPortal(
      <div className="gde gde--page" style={style}>
        <div className="gcs gcs--connecting" data-view="connecting">
          <div className="gcs__body">
            <div className="gcs__center" role="status">
              <div className="gcs__ring gcs__ring--spin" aria-hidden><Loader2 className="size-10 animate-spin" /></div>
              <h2 className="gcs__headline">Connecting your line</h2>
              <p className="gcs__sub">Checking your seat. This takes a few seconds.</p>
            </div>
          </div>
        </div>
      </div>,
      document.body,
    );
  }
  if (!on || !run || !line) return null;
  const shown = engineShown && !docked;
  return createPortal(
    <div ref={dockRef} className={`gde ${docked ? "gde--dock" : "gde--page"}${full && !docked ? " gde--full" : ""}`} style={style}>
      {/* The phone lives in this frame. It stays loaded and in view under our screen, so its timers keep running. */}
      <iframe key={run.round} ref={frameRef} name={FRAME_NAME} title="Dialer phone" allow={DIALER_FRAME_ALLOW} className="galaxy-dialer__frame" tabIndex={shown ? 0 : -1} aria-hidden={!shown} />
      {/* Only the call screen is caught: the frame beside it holds the call and must never unmount on a screen error. */}
      <GalaxyCallScreenBoundary key={`screen-${run.round}`} session={line} compact={docked}>
        <GalaxyCallScreen
          session={line}
          agentName={agentName}
          leadsNote={leadsNote(leads.data, run.campaign)}
          onRestart={restart}
          engineShown={shown}
          onToggleEngine={() => showEngine(!engineShown)}
          onHeadset={() => { askHeadset(); if (docked) navigate(DIALER_PATH); }}
          pool={run.campaign === POOL_CAMPAIGN}
          compact={docked}
          onOpen={() => navigate(DIALER_PATH)}
        />
      </GalaxyCallScreenBoundary>
    </div>,
    document.body,
  );
}
