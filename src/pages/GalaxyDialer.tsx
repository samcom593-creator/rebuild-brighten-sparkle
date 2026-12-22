import { isSamEmail } from "@/lib/samOnly";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { BarChart3, Ear, Loader2, Maximize2, Minimize2, PhoneCall, ShieldCheck, Users, Wifi, PlayCircle, Headphones, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GalaxyDialerOwnerMenu } from "@/components/dialer/GalaxyDialerOwnerMenu";
import { GalaxyDialerDues } from "@/components/dialer/GalaxyDialerDues";
import { GalaxyFixKit } from "@/components/dialer/GalaxyFixKit";
import { GalaxyMyNumbers } from "@/components/dialer/GalaxyMyNumbers";
import { GalaxyLiveFloor, loadCanSupervise } from "@/components/dialer/GalaxyLiveFloor";
import { GalaxyDialPulse } from "@/components/dialer/GalaxyDialPulse";
import { GalaxyTypeSwitch } from "@/components/dialer/GalaxyTypeSwitch";
import { lineStates, lineTypes, pickLine } from "@/lib/galaxyDialPulse";
import "@/styles/galaxy-dialer-more.css";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { DIALER_SESSION_KEY, MY_DIALER_LEADS_KEY, loadDialerSession, loadMyDialerLeads, loadPulse, pulseKey } from "@/lib/galaxyDialerQueries";
import {
  campaignLabel,
  leadsNote,
  probeDialer,
  LEAD_TYPES,
  LEAD_TYPE_CODES,
  SHARED_STATE,
  dropUntypedCampaigns,
  parseCampaign,
} from "@/lib/galaxyDialer";

/** Space kept under the console when the dashboard frame around it cannot be measured. */
const BOTTOM_GAP = 20;

/** The space the line fills while this page is open. Registered with the line so it can sit exactly over it. */
function DialerStage({ onSlot }: { onSlot: (el: HTMLElement | null) => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    onSlot(ref.current);
    return () => onSlot(null);
  }, [onSlot]);
  return <div ref={ref} className="galaxy-dialer__stage" aria-hidden />;
}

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

/**
 * Galaxy Dialer (MP-311 pilot). The agent picks a state and presses Start. The dialer's own agent page signs in
 * inside a frame and runs the phone; Galaxy's call screen sits over it, so the agent only ever sees ours. Both live in
 * GalaxyDialerEngineHost, above every page: this page shows them over its stage, and leaving it keeps the call going
 * in a bar at the bottom of the screen.
 */
export default function GalaxyDialer() {
  const { user, isAdmin } = useAuth();
  const showInventory = isSamEmail(user?.email);
  const [campaign, setCampaign] = useState<string>("");
  // The line itself (phone, call screen, notes) lives above every page; this page starts it and shows it.
  const run = useDialerEngine((s) => s.run);
  // Seat routing changes on the server every minute. Keep idle seats current, including those that had no lines.
  // Once a line is running, EngineHost owns its polling; this page never restarts an active call.
  const session = useQuery({ queryKey: [...DIALER_SESSION_KEY, user?.id], enabled: !!user,
    queryFn: loadDialerSession, staleTime: 15_000, refetchInterval: run ? false : 30_000,
    refetchOnMount: "always", retry: 1 });
  const [starting, setStarting] = useState(false);
  const [startMessage, setStartMessage] = useState("");
  const movedAway = useDialerEngine((s) => s.movedAway);
  const headsetAsk = useDialerEngine((s) => s.headsetAsk);
  const { start, restart, showEngine, setSlot } = useDialerEngine.getState();
  const [fixOpen, setFixOpen] = useState(false);
  const [audioFirst, setAudioFirst] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [floorOpen, setFloorOpen] = useState(false);
  // Live floor (Sam 12-11): the owner, and any upline for their own downline. One small check per sign-in.
  const supervise = useQuery({ queryKey: ["galaxy-dialer", "can-supervise", user?.id], enabled: !!user, queryFn: loadCanSupervise, staleTime: 10 * 60_000, retry: 0 });
  const canSupervise = isAdmin || supervise.data === true;
  const [reach, setReach] = useState<"checking" | "ok" | "blocked">("checking");
  const shellRef = useRef<HTMLElement>(null);
  const fill = useFillHeight(shellRef);
  // Headset on the call screen (here or in the bar on another page) opens the headset panel on this page.
  const headsetSeen = useRef(headsetAsk);
  useEffect(() => {
    if (headsetAsk === headsetSeen.current) return;
    headsetSeen.current = headsetAsk;
    setAudioFirst(true);
    setFixOpen(true);
  }, [headsetAsk]);
  // Full screen (Sam, 2026-12-09: "the small window is just not convenient"). Optional: the pill turns it on/off.
  // Start no longer forces it (Sam 2026-12-09 night: "shouldn't have to be forced full screen"). The whole document
  // goes full screen and this section covers it: the line sits outside this section, so the section alone would hide it.
  const [fullscreen, setFullscreen] = useState(false);
  useEffect(() => {
    const onChange = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  // The page's main canvas isolates its layers, which would keep this section under the sidebar; full screen lifts it.
  useEffect(() => {
    document.documentElement.classList.toggle("gd-full", fullscreen);
    return () => document.documentElement.classList.remove("gd-full");
  }, [fullscreen]);
  // empty-catch-allow:fullscreen-is-optional (a browser that refuses full screen keeps the normal page; nothing to report)
  const goFull = () => { void document.documentElement.requestFullscreen?.().catch(() => setFullscreen(false)); };
  // empty-catch-allow:fullscreen-is-optional
  const leaveFull = () => { if (document.fullscreenElement) void document.exitFullscreen().catch(() => setFullscreen(!!document.fullscreenElement)); };

  const data = session.data;
  // The dialer's own count of leads in this person's campaigns, refreshed each minute.
  const leads = useQuery({ queryKey: [...MY_DIALER_LEADS_KEY, user?.id], queryFn: loadMyDialerLeads, enabled: !!data?.ok, refetchInterval: 60_000, staleTime: 30_000, retry: 1 });
  const campaigns = data?.ok ? dropUntypedCampaigns(data.campaigns) : [];
  // Prefer Veterans when the seat offers it. Use inventory to rank lines within that preference.
  const leadRows = leads.data?.ok ? leads.data.campaigns : [];
  // Keep the smart pool available as a fallback and leave the test line last.
  const veterans = campaigns.filter((id) => parseCampaign(id).type === "VET");
  const stocked = campaigns.filter(id => leadRows.some(c => c.id === id && c.on && c.ready > 0));
  const ordinary = stocked.filter(id => ["VET", "GEN", "FEX"].includes(parseCampaign(id).type ?? ""));
  const readyVets = veterans.filter(id => stocked.includes(id));
  const defaults = readyVets.length ? readyVets : ordinary.length ? ordinary :
    stocked.length ? stocked : veterans.length ? veterans : campaigns;
  const best = defaults.includes("GXPOOL") ? "GXPOOL" : [...defaults].sort((a, b) => {
    if ((a === "GXTEST") !== (b === "GXTEST")) return a === "GXTEST" ? 1 : -1;
    const ra = leadRows.find((c) => c.id === a), rb = leadRows.find((c) => c.id === b);
    return ((rb?.on ? rb.ready : 0) - (ra?.on ? ra.ready : 0)) || ((rb?.on ? rb.leads : 0) - (ra?.on ? ra.leads : 0));
  })[0];
  // The agent's own pick holds only while the seat still has that line, and only for the lines it was made on: a seat
  // changed in Team and leads starts again on the best of its new lines (Sam 12-10: the page kept dialing Hawaii).
  const lineSet = campaigns.join(",");
  const pickedFor = useRef(lineSet);
  useEffect(() => {
    if (pickedFor.current === lineSet) return;
    pickedFor.current = lineSet;
    setCampaign("");
  }, [lineSet]);
  const picked = campaign && campaigns.includes(campaign) && pickedFor.current === lineSet ? campaign : "";
  // Sam 12-11: agents never pick states. The dialer works all of theirs; they pick the lead type only. The start line is
  // the state with the most real conversations per dial today for that type (then the most ready leads), and the
  // dialer host moves them to their next state after 10 quiet minutes.
  const pool = campaigns.includes("GXPOOL");
  const agentPicks = !isAdmin && (!pool || veterans.length > 0);
  const linesNow = useQuery({ queryKey: [...pulseKey(""), user?.id], queryFn: () => loadPulse(""), enabled: !!data?.ok && !pool, refetchInterval: 60_000, staleTime: 30_000, retry: 1 });
  const types = lineTypes(campaigns, LEAD_TYPE_CODES);
  const [leadType, setLeadType] = useState("");
  const bestType = parseCampaign(best ?? "").type ?? "";
  const curType = types.includes(leadType) ? leadType : types.includes(bestType) ? bestType : types[0] ?? "";
  const ofType = (t: string) => campaigns.filter((id) => parseCampaign(id).type === t);
  const readyOf = (id: string) => { const r = leadRows.find((c) => c.id === id); return r?.on ? r.ready : 0; };
  const typeLeads = (t: string) => ofType(t).reduce((n, id) => { const r = leadRows.find((c) => c.id === id); return n + (r?.on ? r.leads : 0); }, 0);
  const eligibleLines = ofType(curType);
  const agentLine = curType ? (pickLine(curType, (linesNow.data?.lines ?? []).filter((line) => eligibleLines.includes(line.id)))
    ?? [...eligibleLines].sort((a, b) => readyOf(b) - readyOf(a))[0]) : undefined;
  const myStates = lineStates(campaigns).map((st) => campaignLabel(`GX${st}`));
  const chosen = run?.campaign || (agentPicks ? agentLine : picked || best) || campaigns[0] || "";
  // One pick for the state, one for the lead type (campaigns are GX + state + type, see parseCampaign).
  const stateOf = (id: string) => (id === "GXTEST" ? "TEST" : parseCampaign(id).state ?? id);
  const stateChoices = Array.from(new Set(campaigns.map(stateOf)));
  const chosenState = stateOf(chosen);
  const typeChoices = campaigns.filter((id) => stateOf(id) === chosenState)
    .sort((a, b) => LEAD_TYPE_CODES.indexOf(parseCampaign(a).type ?? "") - LEAD_TYPE_CODES.indexOf(parseCampaign(b).type ?? ""));
  const pickState = (st: string) => { const first = campaigns.find((id) => stateOf(id) === st); if (first) setCampaign(first); };
  const stateWord = (st: string) => (st === "TEST" ? "Test line" : campaignLabel(`GX${st}`));
  const note = leadsNote(leads.data, chosen, showInventory);
  const ownerTestSeat = isAdmin && campaigns.length === 1 && campaigns[0] === "GXTEST";

  const startCurrentLine = async () => {
    if (!user?.id || !chosen || starting) return;
    setStarting(true);
    setStartMessage("");
    try {
      const result = await session.refetch({ cancelRefetch: false });
      if (result.isError || !result.data) {
        setStartMessage("Could not verify your line. Press Start dialing to try again.");
        return;
      }
      if (!result.data.ok || !dropUntypedCampaigns(result.data.campaigns).includes(chosen)) {
        setStartMessage("Your line assignment changed. Select a current lead type and press Start dialing again.");
        return;
      }
      // Do not launch a second line if a session started while the seat check was in flight.
      if (!useDialerEngine.getState().run) start(user.id, chosen);
    } finally {
      setStarting(false);
    }
  };

  const checkReach = () => {
    setReach("checking");
    void probeDialer().then((ok) => setReach(ok ? "ok" : "blocked"));
  };
  useEffect(() => { if (data?.ok) checkReach(); }, [data?.ok]);

  const live = !!run && !!data?.ok;
  const shell = (body: ReactNode) => (
    <section
      ref={shellRef}
      className={`galaxy-dialer${live ? " galaxy-dialer--live" : ""}${fullscreen ? " galaxy-dialer--full" : ""}`}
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
          {canSupervise ? (
            <button type="button" className="galaxy-dialer__pill galaxy-dialer__pill--menu" onClick={() => { if (fullscreen) leaveFull(); setFloorOpen(true); }}>
              <Ear className="size-3.5" aria-hidden />Live floor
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
      {live ? <GalaxyTypeSwitch campaign={chosen} types={types} /> : null}
      {live ? <GalaxyDialPulse campaign={chosen} showCounts={showInventory} noCallable={note?.empty} /> : null}
      {fixOpen ? <GalaxyFixKit key={audioFirst ? "audio" : "fix"} session={data} live={live} onRestart={restart} onClose={() => setFixOpen(false)} onShowPhone={() => { setFixOpen(false); showEngine(true); }} audioFirst={audioFirst} /> : null}
      {body}
      {canSupervise ? (
        <Dialog open={floorOpen} onOpenChange={setFloorOpen}>
          <DialogContent className="gdm-dialog">
            <DialogTitle className="gdm__title">Live floor</DialogTitle>
            <DialogDescription className="sr-only">Who is on a call, the state of the lead, and listen, talk, take over or send to a rep.</DialogDescription>
            {floorOpen ? <GalaxyLiveFloor /> : null}
          </DialogContent>
        </Dialog>
      ) : null}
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
        <p className="galaxy-dialer__headline">{data?.ok ? "No lead line on your seat yet." : "Your dialer seat is not on."}</p>
        <p className="galaxy-dialer__sub">
          {data?.ok ? "Ask your manager to add one" : "Ask your manager to switch it on"}, or <Link className="underline" to="/dashboard/help?tab=desk">open a ticket in Support Desk</Link>. You can still call your assigned leads from <Link className="underline" to="/dashboard/my-leads">My Leads</Link>.
        </p>
        <GalaxyDialerDues />
        <Button variant="outline" className="galaxy-dialer__ghost" disabled={session.isFetching} onClick={() => void session.refetch()}>Refresh seat</Button>
      </div>,
    );
  }

  if (live) {
    // The line (GalaxyDialerEngineHost) sits exactly over this stage while the page is open.
    return shell(<DialerStage onSlot={setSlot} />);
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
            <p className="galaxy-dialer__sub">{data.referral_only ? "Referral calls only. Use Flip deal to send the client to a contracted writer." : "Galaxy Dialer runs right here. No second login, nothing to install."}</p>
            {data.referral_only && <Link className="galaxy-dialer__calls-link" to="/dashboard/agent-pipeline">Open My Pipeline to flip a deal</Link>}
            {movedAway ? <p className="galaxy-dialer__leads" role="status">Your dialer is open in another tab, so this one turned its phone off. Two phones on one headset send your own voice back to you. Press Start here to move it back.</p> : null}
            {ownerTestSeat ? (
              <div className="galaxy-dialer__leads" role="status">
                <p>Your personal seat is assigned to the test line. The team's Veterans leads and call activity are under Team and leads.</p>
                <button type="button" className="galaxy-dialer__calls-link" onClick={() => setMenuOpen(true)}>View team queues</button>
              </div>
            ) : note ? <p className={note.empty ? "galaxy-dialer__leads galaxy-dialer__leads--empty" : "galaxy-dialer__leads"} role="status">{note.text}</p> : null}
            {startMessage && <p className="galaxy-dialer__leads" role="status">{startMessage}</p>}
            <GalaxyDialerDues />
            {showInventory ? <GalaxyMyNumbers /> : null}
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
              {agentPicks && types.length > 0 ? (
                <div className="space-y-1 text-left">
                  <p className="galaxy-dialer__label" id="galaxy-dialer-agent-type-label">What you are calling</p>
                  <div className="galaxy-dialer__types" role="radiogroup" aria-labelledby="galaxy-dialer-agent-type-label">
                    {types.map((t) => {
                      const n = typeLeads(t);
                      return (
                        <button key={t} type="button" role="radio" aria-checked={curType === t} onClick={() => setLeadType(t)}
                          className={`galaxy-dialer__type${curType === t ? " is-on" : ""}${n === 0 && leadRows.length ? " is-off" : ""}`}>
                          <b>{LEAD_TYPES[t] ?? t}</b>{leadRows.length && n === 0 ? <small>none right now</small> : null}
                        </button>
                      );
                    })}
                  </div>
                  {parseCampaign(chosen).state === SHARED_STATE ? (
                    <p className="galaxy-dialer__states">
                      <b>Every state, shared with the team.</b> The dialer rings several numbers at once for you and hangs up on voicemails, so the first live person comes straight to you.
                    </p>
                  ) : (
                    <p className="galaxy-dialer__states">
                      Your states, set by the office: <b>{myStates.join(" · ")}</b>. {myStates.length > 1 ? `Starting on ${campaignLabel(`GX${parseCampaign(chosen).state ?? ""}`)}. After 10 minutes with no live person, the dialer moves you to your next state by itself.` : "After 10 minutes with no live person, pick another lead type."}
                    </p>
                  )}
                </div>
              ) : null}
              {!isAdmin && pool ? (
                <div className="space-y-1 text-left">
                  {/* Sam, 2026-12-10: "I pick their leads, not them". The office sets the lines; the agent starts on the one with the most ready. */}
                  <p className="galaxy-dialer__label">Your lines, set by the office</p>
                  <ul className="galaxy-dialer__types galaxy-dialer__types--set" aria-label="Lines you are on">
                    {[...campaigns].sort((x, y) => (x === chosen ? -1 : y === chosen ? 1 : 0)).slice(0, 8).map((id) => {
                      const row = leadRows.find((c) => c.id === id);
                      return (
                        <li key={id} className={`galaxy-dialer__type${id === chosen ? " is-on" : ""}${row && !row.on ? " is-off" : ""}`}>
                          <b>{campaignLabel(id)}</b>{row ? <small>{row.on ? (id === chosen ? "dialing this" : "on") : "off"}</small> : null}
                        </li>
                      );
                    })}
                    {campaigns.length > 8 ? <li className="galaxy-dialer__type"><b>+{campaigns.length - 8} more</b></li> : null}
                  </ul>
                </div>
              ) : null}
              <Button size="lg" className="galaxy-dialer__start galaxy-dialer__start--big" disabled={reach !== "ok" || starting} onClick={() => void startCurrentLine()}>
                {reach === "checking" || starting ? <Loader2 className="mr-2 size-5 animate-spin" aria-hidden /> : <PhoneCall className="mr-2 size-5" aria-hidden />}
                {starting ? "Checking current line" : reach === "checking" ? "Checking connection" : "Start dialing"}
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
        <li>{isAdmin ? "Agents pick the lead type; their states are set in Team and leads." : "Your states are set by the office. You pick the lead type."}</li>
        <li>Every call is recorded. Say so first.</li>
        <li>Chrome on a computer, headset on, microphone allowed.</li>
      </ul>
    </>,
  );
}
