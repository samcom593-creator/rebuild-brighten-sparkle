import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { BarChart3, Loader2, Maximize2, Minimize2, PhoneCall, ShieldCheck, Users, Wifi, PlayCircle, Headphones, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GalaxyCallScreen } from "@/components/dialer/GalaxyCallScreen";
import { GalaxyDialerOwnerMenu } from "@/components/dialer/GalaxyDialerOwnerMenu";
import { GalaxyDialerDues } from "@/components/dialer/GalaxyDialerDues";
import { GalaxyFixKit } from "@/components/dialer/GalaxyFixKit";
import { GalaxyMyNumbers } from "@/components/dialer/GalaxyMyNumbers";
import "@/styles/galaxy-dialer-more.css";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useAgentIdentity } from "@/hooks/useAgentIdentity";
import { useAuth } from "@/hooks/useAuth";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import { blockDeploymentRefreshWhile } from "@/lib/deploymentRefresh";
import {
  DIALER_FRAME_ALLOW,
  campaignLabel,
  dialerLoginFields,
  leadsNote,
  postDialerLogin,
  probeDialer,
  spokenName,
  type DialerSession,
  type MyDialerLeads,
  LEAD_TYPES,
  LEAD_TYPE_CODES,
  dropUntypedCampaigns,
  parseCampaign,
  POOL_CAMPAIGN,
} from "@/lib/galaxyDialer";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };
const FRAME_NAME = "galaxy-dialer-frame";

/** Space kept under the console when the dashboard frame around it cannot be measured. */
const BOTTOM_GAP = 20;

/**
 * The height that ends the console at the bottom of the window, so the whole dialer sits on screen
 * with no page scroll. Measured from where the console really starts, because the banners above it come and go.
 */
function useFillHeight(ref: RefObject<HTMLElement>): number | null {
  const [height, setHeight] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const frame = el.closest(".apex-content-frame");
    const measure = () => {
      const box = el.getBoundingClientRect();
      // Whatever the dashboard keeps under the console (padding, margins) stays there; it moves with the console.
      const under = frame ? Math.max(0, frame.getBoundingClientRect().bottom - box.bottom) : BOTTOM_GAP;
      setHeight(Math.max(0, Math.floor(window.innerHeight - (box.top + window.scrollY) - under)));
    };
    measure();
    window.addEventListener("resize", measure);
    const watcher = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    watcher?.observe(frame ?? document.body);
    return () => {
      window.removeEventListener("resize", measure);
      watcher?.disconnect();
    };
  }, [ref]);
  return height;
}

async function loadSession(): Promise<DialerSession> {
  const { data, error } = await client.rpc("galaxy_my_dialer_session");
  if (error) throw new Error(error.message);
  return data as DialerSession;
}

/**
 * Galaxy Dialer (MP-311 pilot). The agent picks a state and presses Start. The dialer's own agent page signs in
 * inside the frame and runs the phone; Galaxy's call screen sits over it, so the agent only ever sees ours.
 */
export default function GalaxyDialer() {
  const session = useQuery({ queryKey: ["galaxy-dialer-session"], queryFn: loadSession, staleTime: 5 * 60_000, retry: 1 });
  const [campaign, setCampaign] = useState<string>("");
  const [started, setStarted] = useState(false);
  // Sam, 2026-12-10: a site update reloaded Jontay's tab in the middle of a sale and the call dropped. While the line is
  // open, no update, stale-build heal or missing-chunk recovery may reload this page (they wait until the agent stops),
  // and closing or refreshing the tab by hand asks first.
  useEffect(() => {
    if (!started) return;
    const release = blockDeploymentRefreshWhile(() => true);
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", ask);
    return () => { release(); window.removeEventListener("beforeunload", ask); };
  }, [started]);
  const [round, setRound] = useState(0);
  const [fixOpen, setFixOpen] = useState(false);
  const [audioFirst, setAudioFirst] = useState(false);
  const [engineShown, setEngineShown] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const { user, isAdmin } = useAuth();
  const me = useAgentIdentity();
  const meta = (user?.user_metadata ?? {}) as Record<string, unknown>;
  const agentName = spokenName(me.identity?.status === "resolved" ? me.identity.row.display_name : null, meta.full_name, meta.name, meta.first_name);
  const [reach, setReach] = useState<"checking" | "ok" | "blocked">("checking");
  const frameRef = useRef<HTMLIFrameElement>(null);
  const shellRef = useRef<HTMLElement>(null);
  const posted = useRef(false);
  const fill = useFillHeight(shellRef);
  // Full screen (Sam, 2026-12-09: "the small window is just not convenient"). Optional: the pill turns it on/off.
  // Start no longer forces it (Sam 2026-12-09 night: "shouldn't have to be forced full screen").
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  // empty-catch-allow:fullscreen-is-optional (a browser that refuses full screen keeps the normal page; nothing to report)
  const goFull = () => { void shellRef.current?.requestFullscreen?.().catch(() => setFullscreen(false)); };
  // empty-catch-allow:fullscreen-is-optional
  const leaveFull = () => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => setFullscreen(!!document.fullscreenElement)); };

  const data = session.data;
  // The dialer's own count of leads in this person's campaigns, refreshed each minute.
  const leads = useQuery({
    queryKey: ["galaxy-dialer", "my-leads"], enabled: !!data?.ok, refetchInterval: 60_000, staleTime: 30_000, retry: 1,
    queryFn: async () => {
      const { data: rows, error } = await client.rpc("galaxy_my_dialer_leads");
      if (error) throw new Error(error.message);
      return rows as MyDialerLeads;
    },
  });
  const campaigns = data?.ok ? dropUntypedCampaigns(data.campaigns) : [];
  // Until the agent picks, start on the line with the most leads ready to ring, then the most loaded.
  const leadRows = leads.data?.ok ? leads.data.campaigns : [];
  // The smart pool wins when the seat has it; the test line is never the default pick.
  const best = campaigns.includes("GXPOOL") ? "GXPOOL" : [...campaigns].sort((a, b) => {
    if ((a === "GXTEST") !== (b === "GXTEST")) return a === "GXTEST" ? 1 : -1;
    const ra = leadRows.find((c) => c.id === a), rb = leadRows.find((c) => c.id === b);
    return ((rb?.on ? rb.ready : 0) - (ra?.on ? ra.ready : 0)) || ((rb?.on ? rb.leads : 0) - (ra?.on ? ra.leads : 0));
  })[0];
  const chosen = campaign || best || campaigns[0] || "";
  // One pick for the state, one for the lead type (campaigns are GX + state + type, see parseCampaign).
  const stateOf = (id: string) => (id === "GXTEST" ? "TEST" : parseCampaign(id).state ?? id);
  const stateChoices = Array.from(new Set(campaigns.map(stateOf)));
  const chosenState = stateOf(chosen);
  const typeChoices = campaigns.filter((id) => stateOf(id) === chosenState)
    .sort((a, b) => LEAD_TYPE_CODES.indexOf(parseCampaign(a).type ?? "") - LEAD_TYPE_CODES.indexOf(parseCampaign(b).type ?? ""));
  const pickState = (st: string) => { const first = campaigns.find((id) => stateOf(id) === st); if (first) setCampaign(first); };
  const stateWord = (st: string) => (st === "TEST" ? "Test line" : campaignLabel(`GX${st}`));
  const note = leadsNote(leads.data, chosen);

  const checkReach = () => {
    setReach("checking");
    void probeDialer().then((ok) => setReach(ok ? "ok" : "blocked"));
  };
  useEffect(() => { if (data?.ok) checkReach(); }, [data?.ok]);

  // Sign in once the frame exists. The form is built, posted and removed in one step.
  useEffect(() => {
    if (!started || posted.current || !data?.ok || !chosen || !frameRef.current) return;
    posted.current = true;
    const box = frameRef.current.getBoundingClientRect();
    postDialerLogin(FRAME_NAME, dialerLoginFields(data, chosen, { width: box.width, height: box.height }));
  }, [started, data, chosen, round]);

  // Start again: a new frame and a new sign-in, from the Start button.
  const restart = () => {
    posted.current = false;
    setEngineShown(false);
    setStarted(false);
    setRound((n) => n + 1);
  };

  // Sam 2026-12-10, "audio not working for people": the dialer open in two tabs is two phones on one headset,
  // and the agent hears their own voice come back. The tab that started last keeps the phone; any other
  // tab in this browser lets its phone go and says so.
  const [movedAway, setMovedAway] = useState(false);
  useEffect(() => {
    if (!started || typeof BroadcastChannel === "undefined") return;
    const channel = new BroadcastChannel("galaxy-dialer-phone");
    const me = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    channel.onmessage = (event: MessageEvent) => {
      const msg = event.data as { type?: string; from?: string } | null;
      if (msg?.type !== "phone-started" || msg.from === me) return;
      posted.current = false;
      setEngineShown(false);
      setStarted(false);
      setRound((n) => n + 1);
      setMovedAway(true);
    };
    channel.postMessage({ type: "phone-started", from: me });
    setMovedAway(false);
    return () => channel.close();
  }, [started]);

  const live = started && data?.ok;
  const shell = (body: ReactNode) => (
    <section
      ref={shellRef}
      className={live ? "galaxy-dialer galaxy-dialer--live" : "galaxy-dialer"}
      style={fill ? ({ "--gd-fill": `${fill}px` } as CSSProperties) : undefined}
      aria-label="Galaxy Dialer"
    >
      <header className="galaxy-dialer__bar">
        {live ? null : <GalaxyLogo className="h-8 w-auto shrink-0" alt="Galaxy Financial" />}
        <h1 className="galaxy-dialer__title">Galaxy <span>Dialer</span></h1>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {live ? <span className="galaxy-dialer__pill galaxy-dialer__pill--live"><i aria-hidden />On the phones · {campaignLabel(chosen)}</span> : null}
          <span className="galaxy-dialer__pill"><ShieldCheck className="size-3.5" aria-hidden />Recorded line</span>
          <Link to="/dashboard/recordings" className="galaxy-dialer__pill galaxy-dialer__pill--btn"><PlayCircle className="size-3.5" aria-hidden />My calls</Link>
          <button type="button" className="galaxy-dialer__pill galaxy-dialer__pill--btn" onClick={() => { setAudioFirst(true); setFixOpen((o) => !(o && audioFirst)); }} aria-expanded={fixOpen && audioFirst}><Headphones className="size-3.5" aria-hidden />Headset</button>
          <button type="button" className="galaxy-dialer__pill galaxy-dialer__pill--btn" onClick={() => { setAudioFirst(false); setFixOpen((o) => !(o && !audioFirst)); }} aria-expanded={fixOpen && !audioFirst}><Wrench className="size-3.5" aria-hidden />Fix my dialer</button>
          {live ? (
            <button type="button" className="galaxy-dialer__pill galaxy-dialer__pill--btn" onClick={fullscreen ? leaveFull : goFull} aria-pressed={fullscreen}>
              {fullscreen ? <Minimize2 className="size-3.5" aria-hidden /> : <Maximize2 className="size-3.5" aria-hidden />}{fullscreen ? "Exit full screen" : "Full screen"}
            </button>
          ) : null}
          {isAdmin ? (
            <>
              <Link to="/dashboard/dialer-analytics" className="galaxy-dialer__pill galaxy-dialer__pill--btn"><BarChart3 className="size-3.5" aria-hidden />Analytics</Link>
              <button type="button" className="galaxy-dialer__pill galaxy-dialer__pill--menu" onClick={() => { if (fullscreen) leaveFull(); setMenuOpen(true); }}>
                <Users className="size-3.5" aria-hidden />Team and leads
              </button>
            </>
          ) : null}
        </div>
      </header>
      {fixOpen ? <GalaxyFixKit key={audioFirst ? "audio" : "fix"} session={data} live={live} onRestart={restart} onClose={() => setFixOpen(false)} onShowPhone={() => { setFixOpen(false); setEngineShown(true); }} audioFirst={audioFirst} /> : null}
      {body}
      {isAdmin ? (
        <Dialog open={menuOpen} onOpenChange={setMenuOpen}>
          <DialogContent className="gdm-dialog">
            <DialogTitle className="gdm__title">Team and leads</DialogTitle>
            <DialogDescription className="sr-only">Leads in every state, who is on the dialer, and a switch for each agent's seat.</DialogDescription>
            {menuOpen ? <GalaxyDialerOwnerMenu /> : null}
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );

  if (session.isLoading) {
    return shell(<div className="galaxy-dialer__hero"><p className="flex items-center gap-2 text-sm text-white/70"><Loader2 className="size-4 animate-spin" aria-hidden />Checking your dialer seat.</p></div>);
  }
  if (session.isError && !session.data) {
    return shell(
      <div className="galaxy-dialer__hero" role="alert">
        <p className="galaxy-dialer__headline">The dialer did not load.</p>
        <p className="galaxy-dialer__sub">We could not check your seat. Nothing was dialed.</p>
        <div><Button className="galaxy-dialer__start" onClick={() => void session.refetch()}>Try again</Button></div>
      </div>,
    );
  }
  if (!data?.ok || campaigns.length === 0) {
    return shell(
      <div className="galaxy-dialer__hero">
        <p className="galaxy-dialer__headline">Seats are opening soon.</p>
        <p className="galaxy-dialer__sub">A few agents are on Galaxy Dialer first. Yours shows up here the moment it is switched on. Keep dialing where you dial today.</p>
        <GalaxyDialerDues />
      </div>,
    );
  }

  if (started && data?.ok) {
    return shell(
      <div className="galaxy-dialer__stage">
        {/* The phone lives in this frame. It stays loaded and in view under our screen, so its timers keep running. */}
        <iframe key={round} ref={frameRef} name={FRAME_NAME} title="Dialer phone" allow={DIALER_FRAME_ALLOW} className="galaxy-dialer__frame" tabIndex={engineShown ? 0 : -1} aria-hidden={!engineShown} />
        <GalaxyCallScreen
          key={`screen-${round}`}
          session={{ login: data.login, pass: data.pass }}
          agentName={agentName}
          leadsNote={note}
          onRestart={restart}
          engineShown={engineShown}
          onToggleEngine={() => setEngineShown((v) => !v)}
          onHeadset={() => { setAudioFirst(true); setFixOpen(true); }}
          pool={chosen === POOL_CAMPAIGN}
        />
      </div>,
    );
  }

  return shell(
    <>
      <div className="galaxy-dialer__hero">
        {reach === "blocked" ? (
          <div role="alert" className="galaxy-dialer__stack">
            <p className="galaxy-dialer__headline"><Wifi className="mr-3 inline size-8 align-[-4px]" aria-hidden />Can't reach the dialer from this connection.</p>
            {/* Sam, 2026-12-10: never ask agents to sign in or approve a network. Every US connection is let in. */}
            <p className="galaxy-dialer__sub">Turn off any VPN or switch to your home Wi-Fi or phone data, then press Check again.</p>
            <div className="galaxy-dialer__actions">
              <Button variant="outline" className="galaxy-dialer__ghost" onClick={checkReach}>Check again</Button>
            </div>
          </div>
        ) : (
          <>
            <p className={reach === "ok" ? "galaxy-dialer__pill galaxy-dialer__pill--live" : "galaxy-dialer__pill"}>
              {reach === "ok" ? <i aria-hidden /> : null}
              {reach === "ok" ? "Line ready" : "Connecting"}{campaigns.length === 1 ? ` · ${campaignLabel(chosen)}` : ""}
            </p>
            <p className="galaxy-dialer__headline galaxy-dialer__headline--hero">Your leads. Your states.<span>Dial.</span></p>
            <p className="galaxy-dialer__sub">Galaxy Dialer runs right here. No second login, nothing to install.</p>
            {movedAway ? <p className="galaxy-dialer__leads" role="status">Your dialer is open in another tab, so this one turned its phone off. Two phones on one headset send your own voice back to you. Press Start here to move it back.</p> : null}
            {note ? <p className={note.empty ? "galaxy-dialer__leads galaxy-dialer__leads--empty" : "galaxy-dialer__leads"} role="status">{note.text}</p> : null}
            <GalaxyDialerDues />
            <GalaxyMyNumbers />
            <Link to="/dashboard/recordings" className="galaxy-dialer__calls-link"><PlayCircle className="size-4" aria-hidden />Play back my calls · every call is there within a few minutes</Link>
            <div className="galaxy-dialer__actions">
              {isAdmin && stateChoices.length > 1 ? (
                <div className="space-y-1 text-left">
                  <p className="text-xs font-bold uppercase tracking-widest text-white/60" id="galaxy-dialer-state-label">State to dial</p>
                  <Select value={chosenState} onValueChange={pickState}>
                    <SelectTrigger className="galaxy-dialer__select w-48" aria-labelledby="galaxy-dialer-state-label"><SelectValue /></SelectTrigger>
                    <SelectContent>{stateChoices.map((st) => <SelectItem key={st} value={st}>{stateWord(st)}</SelectItem>)}</SelectContent>
                  </Select>
                </div>
              ) : null}
              {isAdmin && typeChoices.length > 1 ? (
                <div className="space-y-1 text-left">
                  <p className="galaxy-dialer__label" id="galaxy-dialer-type-label">Lead type</p>
                  <div className="galaxy-dialer__types" role="radiogroup" aria-labelledby="galaxy-dialer-type-label">
                    {typeChoices.map((id) => {
                      const row = leadRows.find((c) => c.id === id);
                      const t = parseCampaign(id).type;
                      return (
                        <button key={id} type="button" role="radio" aria-checked={chosen === id} onClick={() => setCampaign(id)}
                          className={`galaxy-dialer__type${chosen === id ? " is-on" : ""}${row && !row.on ? " is-off" : ""}`}>
                          <b>{t ? LEAD_TYPES[t] : "All leads"}</b>{row ? <small>{row.on ? row.leads.toLocaleString("en-US") : "off"}</small> : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              {!isAdmin && campaigns.length > 0 ? (
                <div className="space-y-1 text-left">
                  {/* Sam, 2026-12-10: "I pick their leads, not them". The office sets the lines; the agent starts on the one with the most ready. */}
                  <p className="galaxy-dialer__label">Your lines, set by the office</p>
                  <ul className="galaxy-dialer__types galaxy-dialer__types--set" aria-label="Lines you are on">
                    {[...campaigns].sort((x, y) => (x === chosen ? -1 : y === chosen ? 1 : 0)).slice(0, 8).map((id) => {
                      const row = leadRows.find((c) => c.id === id);
                      return (
                        <li key={id} className={`galaxy-dialer__type${id === chosen ? " is-on" : ""}${row && !row.on ? " is-off" : ""}`}>
                          <b>{campaignLabel(id)}</b>{row ? <small>{row.on ? `${row.leads.toLocaleString("en-US")}${id === chosen ? " · dialing this" : ""}` : "off"}</small> : null}
                        </li>
                      );
                    })}
                    {campaigns.length > 8 ? <li className="galaxy-dialer__type"><b>+{campaigns.length - 8} more</b></li> : null}
                  </ul>
                </div>
              ) : null}
              <Button size="lg" className="galaxy-dialer__start galaxy-dialer__start--big" disabled={reach !== "ok"} onClick={() => setStarted(true)}>
                {reach === "checking" ? <Loader2 className="mr-2 size-5 animate-spin" aria-hidden /> : <PhoneCall className="mr-2 size-5" aria-hidden />}
                {reach === "checking" ? "Checking connection" : "Start dialing"}
              </Button>
              {isAdmin ? (
                <Button size="lg" variant="outline" className="galaxy-dialer__ghost" onClick={() => setMenuOpen(true)}>
                  <Users className="mr-2 size-5" aria-hidden />Team and leads
                </Button>
              ) : null}
            </div>
          </>
        )}
      </div>
      <ul className="galaxy-dialer__rules">
        <li>Your states and lead types are set by the office.</li>
        <li>Every call is recorded. Say so first.</li>
        <li>Chrome on a computer, headset on, microphone allowed.</li>
      </ul>
    </>,
  );
}
