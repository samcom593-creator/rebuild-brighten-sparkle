import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { GalaxyCallScreen } from "@/components/dialer/GalaxyCallScreen";
import "@/styles/galaxy-dialer-more.css";
import { useAgentIdentity } from "@/hooks/useAgentIdentity";
import { useAuth } from "@/hooks/useAuth";
import { blockDeploymentRefreshWhile } from "@/lib/deploymentRefresh";
import { DIALER_FRAME_ALLOW, POOL_CAMPAIGN, dialerLoginFields, leadsNote, postDialerLogin, spokenName } from "@/lib/galaxyDialer";
import { DIALER_PATH, useDialerEngine } from "@/lib/galaxyDialerEngine";
import { DIALER_SESSION_KEY, MY_DIALER_LEADS_KEY, loadDialerSession, loadMyDialerLeads } from "@/lib/galaxyDialerQueries";

const FRAME_NAME = "galaxy-dialer-frame";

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
  const { restart, handOver, showEngine, askHeadset } = useDialerEngine.getState();
  const { user } = useAuth();
  const me = useAgentIdentity();
  const navigate = useNavigate();
  const meta = (user?.user_metadata ?? {}) as Record<string, unknown>;
  const agentName = spokenName(me.identity?.status === "resolved" ? me.identity.row.display_name : null, meta.full_name, meta.name, meta.first_name);

  const session = useQuery({ queryKey: DIALER_SESSION_KEY, queryFn: loadDialerSession, enabled: !!run, staleTime: 5 * 60_000, retry: 1 });
  const data = session.data;
  const leads = useQuery({ queryKey: MY_DIALER_LEADS_KEY, queryFn: loadMyDialerLeads, enabled: !!run && !!data?.ok, refetchInterval: 60_000, staleTime: 30_000, retry: 1 });

  // The sign-in this line was started with. Held for the whole line, so a later refresh of the seat can never pull the
  // frame (and the call in it) out from under the agent.
  const [line, setLine] = useState<{ round: number; login: string; pass: string } | null>(null);
  useEffect(() => {
    if (run && data?.ok && line?.round !== run.round) setLine({ round: run.round, login: data.login, pass: data.pass });
  }, [run, data, line?.round]);
  const on = !!run && line?.round === run.round;

  // Someone else signed in on this browser: the line ends. A sign-out alone does not end it: a failed token refresh
  // looks the same, and the call in the frame does not depend on the site sign-in. The bar keeps Hang up and End session.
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

  // Sign in once the frame is in place. The form is built, posted and removed in one step.
  const frameRef = useRef<HTMLIFrameElement>(null);
  const postedFor = useRef<number | null>(null);
  useEffect(() => {
    if (!on || !run || !data?.ok || postedFor.current === run.round || !frameRef.current || (slot && !box)) return;
    postedFor.current = run.round;
    const r = frameRef.current.getBoundingClientRect();
    postDialerLogin(FRAME_NAME, dialerLoginFields(data, run.campaign, { width: r.width, height: r.height }));
  }, [on, run, data, slot, box]);

  if (!on || !run || !line) return null;
  const shown = engineShown && !docked;
  const style: CSSProperties | undefined = !docked && box ? { top: box.top, left: box.left, width: box.width, height: box.height } : undefined;
  return createPortal(
    <div className={`gde ${docked ? "gde--dock" : "gde--page"}${full && !docked ? " gde--full" : ""}`} style={style}>
      {/* The phone lives in this frame. It stays loaded and in view under our screen, so its timers keep running. */}
      <iframe key={run.round} ref={frameRef} name={FRAME_NAME} title="Dialer phone" allow={DIALER_FRAME_ALLOW} className="galaxy-dialer__frame" tabIndex={shown ? 0 : -1} aria-hidden={!shown} />
      <GalaxyCallScreen
        key={`screen-${run.round}`}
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
    </div>,
    document.body,
  );
}
