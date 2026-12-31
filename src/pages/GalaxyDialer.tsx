import { GalaxySeatRequests, RequestGalaxySeat } from "@/components/dialer/GalaxySeatRequests";
import { isDialerOwner } from "@/lib/samOnly";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "react-router-dom";
import { BarChart3, Ear, Loader2, Maximize2, Minimize2, PhoneCall, ShieldCheck, Users, Wifi, PlayCircle, Headphones, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GalaxyDialerOwnerMenu } from "@/components/dialer/GalaxyDialerOwnerMenu";
import { GalaxyDialerDues } from "@/components/dialer/GalaxyDialerDues";
import { GalaxyFixKit } from "@/components/dialer/GalaxyFixKit";
import { GalaxyMyNumbers } from "@/components/dialer/GalaxyMyNumbers";
import { GalaxyPolicyholderReview } from "@/components/dialer/GalaxyPolicyholderReview";
import { GalaxyLiveFloor, loadCanSupervise } from "@/components/dialer/GalaxyLiveFloor";
import { GalaxyDialPulse } from "@/components/dialer/GalaxyDialPulse";
import { GalaxyTypeSwitch } from "@/components/dialer/GalaxyTypeSwitch";
import { lineTypes, pickLine } from "@/lib/galaxyDialPulse";
import "@/styles/galaxy-dialer-more.css";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useAuth } from "@/hooks/useAuth";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { useAssignedDialQueue, assignedQueueFor } from "@/lib/assignedDialQueue";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { DIALER_SESSION_KEY, MY_DIALER_LEADS_KEY, loadAssignedPos, loadCallFirst, loadDialerSession, loadMyDialerLeads, loadPulse, pulseKey } from "@/lib/galaxyDialerQueries";
import {
  leadsNote,
  probeDialer, policyholderRows,
  LEAD_TYPES,
  LEAD_TYPE_CODES,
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
 * Galaxy Dialer (MP-311 pilot). The agent picks a lead type and Galaxy chooses an authorized state. The dialer's own agent page signs in
 * inside a frame and runs the phone; Galaxy's call screen sits over it, so the agent only ever sees ours. Both live in
 * GalaxyDialerEngineHost, above every page: this page shows them over its stage, and leaving it keeps the call going
 * in a bar at the bottom of the screen.
 */
export default function GalaxyDialer() {
  const { user, isAdmin } = useAuth();
  const showInventory = isDialerOwner(user?.id, isAdmin);
  // The line itself (phone, call screen, notes) lives above every page; this page starts it and shows it.
  const run = useDialerEngine((s) => s.run);
  const assignedQueue = useAssignedDialQueue(s => assignedQueueFor(s.queue, user?.id));
  const launchSeen = useRef<number | null>(null);
  // Seat routing changes on the server every minute. Keep idle seats current, including those that had no lines.
  // Once a line is running, EngineHost owns its polling; this page never restarts an active call.
  const session = useQuery({ queryKey: [...DIALER_SESSION_KEY, user?.id], enabled: !!user,
    queryFn: loadDialerSession, staleTime: 15_000, refetchInterval: run ? false : 30_000,
    refetchOnMount: "always", retry: 1 });
  const [starting, setStarting] = useState(false);
  const [startMessage, setStartMessage] = useState("");
  // Why the line came back to Start without the agent asking (the line's own seat check), until the next Start.
  const startNote = useDialerEngine((s) => s.startNote);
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
  const leadRows = !leads.isError && !leads.isPaused && leads.data?.ok && leads.data.fresh ? leads.data.campaigns : [];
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
  const pool = campaigns.includes("GXPOOL");
  const linesNow = useQuery({ queryKey: [...pulseKey(""), user?.id], queryFn: () => loadPulse(""), enabled: !!data?.ok && (!pool || veterans.length > 0), refetchInterval: 60_000, staleTime: 30_000, retry: 1 });
  const types = lineTypes(campaigns, LEAD_TYPE_CODES);
  const [leadType, setLeadType] = useState("");
  const bestType = parseCampaign(best ?? "").type ?? "";
  const curType = types.includes(leadType) ? leadType : types.includes(bestType) ? bestType : types[0] ?? "";
  const ofType = (t: string) => campaigns.filter((id) => parseCampaign(id).type === t);
  const readyOf = (id: string) => { const r = leadRows.find((c) => c.id === id); return r?.on ? r.ready : 0; };
  // A loaded line can be closed locally. Missing snapshots cannot establish zero.
  const availability = (type: string) => {
    const ids = ofType(type);
    if (ids.some(id => readyOf(id) > 0)) return "Ready now";
    if (ids.every(id => leadRows.some(r => r.id === id))) return "None ready";
    return leads.isFetching ? "Checking…" : "Unconfirmed";
  };
  const eligibleLines = ofType(curType);
  const agentLine = curType ? (pickLine(curType, (linesNow.data?.lines ?? []).filter((line) => eligibleLines.includes(line.id) && (!leadRows.length || readyOf(line.id) > 0)))
    ?? [...eligibleLines].sort((a, b) => readyOf(b) - readyOf(a))[0]) : undefined;
  const chosen = run?.campaign || agentLine || best || campaigns[0] || "";
  const access = data?.ok ? data.pos_access : null;
  const selectedPos = useDialerEngine(s => s.posOnly);
  const pos = !!access && selectedPos && !assignedQueue?.items.length;
  useEffect(() => {
    if (selectedPos && data?.ok && !access) useDialerEngine.getState().selectPos(false);
  }, [selectedPos, data?.ok, access]);
  const selectPos = useDialerEngine.getState().selectPos;
  const queue = useQuery({
    queryKey: ["galaxy-dialer", "call-first", data?.ok ? data.login : "", user?.id],
    queryFn: loadCallFirst, enabled: access === "private" && pos && !run, refetchInterval: 30_000, retry: 1,
  });
  const assignedPos = useQuery({
    queryKey: ["galaxy-dialer", "assigned-pos", user?.id],
    queryFn: loadAssignedPos, enabled: access === "assigned" && pos && !run,
    refetchInterval: 60_000, retry: 1,
  });
  const posStatus = access === "assigned" ? assignedPos : queue;
  const posCount = access === "assigned" ? assignedPos.data?.length ?? 0 : policyholderRows(queue.data).length;
  const switchToPos = async () => {
    if (access === "private") { selectPos(true); return; }
    if (!run || !user || access !== "assigned" || assignedPos.isFetching) return;
    const result = await assignedPos.refetch();
    const engine = useDialerEngine.getState();
    if (engine.run?.round !== run.round || engine.callStatus !== "paused" ||
        assignedQueueFor(useAssignedDialQueue.getState().queue, user.id)?.items.length) return;
    if (result.isError || !result.data?.length) {
      setStartMessage(result.isError ? "Could not check your POS assignments." : "No eligible POS leads right now.");
      return;
    }
    setStartMessage("");
    selectPos(false);
    const store = useAssignedDialQueue.getState();
    store.load(user.id, result.data);
    store.pause("POS ready. Resume to start auto-dialing.");
  };
  const posButton = access && !assignedQueue?.items.length && (
    <button type="button" role="radio" disabled={starting} aria-checked={pos} onClick={() => selectPos(true)}
      className={`galaxy-dialer__type${pos ? " is-on" : ""}`}>
      <b>POS · Policyholders</b>
    </button>
  );
  const note = pos || assignedQueue?.items.length || leads.isError || leads.isPaused ? null : leadsNote(leads.data, chosen);
  const recheck = pos ? posStatus : leads;
  const emptyLine = !!note?.empty && chosen !== "GXTEST";
  const showRecheck = !assignedQueue?.items.length && (pos ? posStatus.isError || posStatus.isPaused || (!posStatus.isPending && !posCount)
    : emptyLine || leads.isError || leads.isPaused || (leads.data && (!leads.data.ok || !leads.data.fresh)));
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
      if (!useDialerEngine.getState().run) {
        if (pos && result.data.pos_access !== access) {
          setStartMessage("Your POS access changed. Check your assignments.");
          return;
        }
        if (pos && access === "assigned" && !assignedQueue?.items.length) {
          const current = await assignedPos.refetch();
          if (current.isError || !current.data?.length || useDialerEngine.getState().run) {
            setStartMessage("Could not confirm a policyholder to call. Check My Leads.");
            return;
          }
          selectPos(false);
          useAssignedDialQueue.getState().load(user.id, current.data);
        }
        useDialerEngine.getState().setPosRunning(pos && access === "private" && !assignedQueue?.items.length);
        start(user.id, chosen);
      }
    } finally {
      setStarting(false);
    }
  };

  const checkReach = () => {
    setReach("checking");
    void probeDialer().then((ok) => setReach(ok ? "ok" : "blocked"));
  };
  useEffect(() => { if (data?.ok) checkReach(); }, [data?.ok]);

  useEffect(() => {
    if (run || starting || reach !== "ok" || !data?.ok || !chosen || !assignedQueue?.enabled || !assignedQueue.items.length ||
        launchSeen.current === assignedQueue.serial) return;
    launchSeen.current = assignedQueue.serial;
    void startCurrentLine();
  }, [run, starting, reach, data?.ok, chosen, assignedQueue]); // Start once from the explicit My Leads button.
  const live = !!run && !!data?.ok;
  const shell = (body: ReactNode, status?: ReactNode) => (
    <section
      ref={shellRef}
      className={`galaxy-dialer${live ? " galaxy-dialer--live" : ""}${fullscreen ? " galaxy-dialer--full" : ""}`}
      style={fill ? ({ "--gd-fill": `${fill}px` } as CSSProperties) : undefined}
      aria-label="Galaxy Dialer"
    >
      <header className="galaxy-dialer__bar">
        {live ? null : <GalaxyLogo className="h-8 w-auto shrink-0" alt="Galaxy Financial" />}
        <h1 className="galaxy-dialer__title">Galaxy <span>Dialer</span></h1>
        {status}
        <div className="galaxy-dialer__tools ml-auto flex flex-wrap items-center justify-end gap-2">
          {live ? <span className="galaxy-dialer__pill galaxy-dialer__pill--live"><i aria-hidden />{pos ? "POS · Policyholders" : "On the phones"}</span> : null}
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
      {!live && isAdmin && showInventory && user && <GalaxySeatRequests ownerId={user.id} />}
      {!live && assignedQueue?.items.length ? <div className="px-3 py-2 text-sm text-muted-foreground" role="status">Assigned leads ready · {assignedQueue.items.length} remaining. Connect your dialer to start.</div> : null}
      {live && !assignedQueue?.items.length ? <GalaxyTypeSwitch campaign={chosen} types={types} onPos={access ? switchToPos : undefined} /> : null}
      {live && startMessage && <p role="status">{startMessage}</p>}
      {live && !pos && !assignedQueue?.items.length ? <GalaxyDialPulse campaign={chosen} showCounts={showInventory} noCallable={note?.empty} /> : null}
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
          {/* MP-316: seats and lead lines are set by Sam (owner_switch), not a manager. Point at the button that reaches him. */}
          {data?.ok ? "Tap Request dialer access below and Sam adds one" : "Tap Request dialer access below. Sam switches seats on"}. Follow your request in <Link className="underline" to="/dashboard/help?tab=desk">Support Desk</Link>. You can still call your assigned leads from <Link className="underline" to="/dashboard/my-leads">My Leads</Link>.
        </p>
        <GalaxyDialerDues />
        <div className="flex flex-wrap justify-center gap-2">
          <Button asChild><Link to="/dashboard/my-leads">Call assigned leads</Link></Button>
          <RequestGalaxySeat />
          <Button variant="outline" className="galaxy-dialer__ghost" disabled={session.isFetching} onClick={() => void session.refetch()}>Refresh seat</Button>
        </div>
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
            <p className="galaxy-dialer__headline galaxy-dialer__headline--hero">Ready to dial?</p>
            <p className="galaxy-dialer__sub">{data.referral_only ? "No carrier contract on file yet. Licensed: post the sale as a comp split with the contracted agent who wrote it. Not licensed: use Flip deal." : "Galaxy Dialer runs right here. No second login, nothing to install."}</p>
            {data.referral_only && <Link className="galaxy-dialer__calls-link" to="/dashboard/agent-pipeline">Open My Pipeline to flip a deal</Link>}
            {movedAway ? <p className="galaxy-dialer__leads" role="status">Your dialer is open in another tab, so this one turned its phone off. Two phones on one headset send your own voice back to you. Press Start here to move it back.</p> : null}
            {pos ? (
              <p className="galaxy-dialer__leads" role="status">
                {posStatus.isError || posStatus.isPaused ? "Could not load policyholders. Try again." : posStatus.isFetching && !posStatus.data ? "Checking policyholders…" :
                  posCount ? access === "assigned" ? `${posCount} assigned policyholders ready. Save each result to dial the next.` : "Start once. The next policyholder dials after you save each result." : "No eligible POS leads to call right now. Your queue refreshes automatically."}
              </p>
            ) : ownerTestSeat ? (
              <div className="galaxy-dialer__leads" role="status">
                <p>Your personal seat is assigned to the test line. The team's Veterans leads and call activity are under Team and leads.</p>
                <button type="button" className="galaxy-dialer__calls-link" onClick={() => setMenuOpen(true)}>View team queues</button>
              </div>
            ) : note ? <p className={note.empty ? "galaxy-dialer__leads galaxy-dialer__leads--empty" : "galaxy-dialer__leads"} role="status">{note.text}</p> : null}
            {showRecheck ? (
              <div className="flex flex-wrap items-center justify-center gap-3">
                <Button type="button" variant="outline" className="galaxy-dialer__ghost min-h-11"
                  disabled={recheck.isFetching} onClick={() => void recheck.refetch()}>
                  {recheck.isFetching ? "Checking…" : "Check availability"}
                </Button>
                <Link className="galaxy-dialer__calls-link inline-flex min-h-11 items-center" to="/dashboard/my-leads">Open My Leads</Link>
              </div>
            ) : null}
            {startMessage || startNote ? <p className="galaxy-dialer__leads" role="status">{startMessage || startNote}</p> : null}
            <div className="galaxy-dialer__actions">
              {types.length > 0 || posButton ? (
                <div className="space-y-1 text-left">
                  <p className="galaxy-dialer__label" id="galaxy-dialer-agent-type-label">Lead type</p>
                  <div className="galaxy-dialer__types" role="radiogroup" aria-labelledby="galaxy-dialer-agent-type-label">
                    {!types.length && posButton ? (
                      <button type="button" role="radio" disabled={starting} aria-checked={!pos} onClick={() => selectPos(false)}
                        className={`galaxy-dialer__type${!pos ? " is-on" : ""}`}>Regular line</button>
                    ) : null}
                    {types.map((t) => {
                      const state = availability(t);
                      return (
                        <button key={t} type="button" role="radio" disabled={starting} aria-checked={!pos && curType === t} onClick={() => { selectPos(false); setLeadType(t); }}
                          className={`galaxy-dialer__type${!pos && curType === t ? " is-on" : ""}${state === "None ready" ? " is-off" : ""}`}>
                          <b>{LEAD_TYPES[t] ?? t}</b><small>{state}</small>
                        </button>
                      );
                    })}
                    {posButton}
                  </div>
                </div>
              ) : null}
              <Button size="lg" className="galaxy-dialer__start galaxy-dialer__start--big" disabled={reach !== "ok" || starting || emptyLine || (pos && (!posCount || posStatus.isError || posStatus.isPaused))} onClick={() => void startCurrentLine()}>
                {reach === "checking" || starting ? <Loader2 className="mr-2 size-5 animate-spin" aria-hidden /> : <PhoneCall className="mr-2 size-5" aria-hidden />}
                {starting ? "Checking current line" : reach === "checking" ? "Checking connection" : emptyLine ? "No calls ready" : pos ? "Start POS auto-dial" : "Start dialing"}
              </Button>
              {isAdmin ? (
                <Button size="lg" variant="outline" className="galaxy-dialer__ghost" onClick={() => setMenuOpen(true)}>
                  <Users className="mr-2 size-5" aria-hidden />Team and leads
                </Button>
              ) : null}
            </div>
            <GalaxyDialerDues />
            {showInventory ? <GalaxyMyNumbers /> : null}
            {user?.id && showInventory ? <GalaxyPolicyholderReview userId={user.id} /> : null}
            <Link to="/dashboard/recordings" className="galaxy-dialer__calls-link"><PlayCircle className="size-4" aria-hidden />Play back my calls · every call is there within a few minutes</Link>
          </>
        )}
      </div>
      <ul className="galaxy-dialer__rules">
        <li>{isAdmin ? "Agents pick the lead type; their states are set in Team and leads." : "Your states are set by the office. You pick the lead type."}</li>
        <li>Every call is recorded. Say so first.</li>
        <li>Chrome on a computer, headset on, microphone allowed.</li>
      </ul>
    </>,
    reach === "blocked" ? undefined : (
      <p className={reach === "ok" ? "galaxy-dialer__pill galaxy-dialer__pill--live" : "galaxy-dialer__pill"} role="status">
        {reach === "ok" ? <i aria-hidden /> : null}
        {reach === "ok" ? "Line ready" : "Connecting"}
      </p>
    ),
  );
}
