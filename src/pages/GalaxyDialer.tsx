import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, PhoneCall, ShieldCheck, Wifi } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GalaxyLogo } from "@/components/layout/GalaxyLogo";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { supabase } from "@/integrations/supabase/client";
import {
  DIALER_APPROVE_URL,
  DIALER_FRAME_ALLOW,
  campaignLabel,
  dialerLoginFields,
  postDialerLogin,
  probeDialer,
  type DialerSession,
} from "@/lib/galaxyDialer";

type Rpc = (fn: string, args?: Record<string, unknown>) => Promise<{ data: unknown; error: { message: string } | null }>;
const client = supabase as unknown as { rpc: Rpc };
const FRAME_NAME = "galaxy-dialer-frame";

async function loadSession(): Promise<DialerSession> {
  const { data, error } = await client.rpc("galaxy_my_dialer_session");
  if (error) throw new Error(error.message);
  return data as DialerSession;
}

/**
 * Galaxy Dialer (MP-311 pilot). The agent picks a state, presses Start, and the dialer's own agent
 * screen opens here already signed in. Calls run through the browser phone inside the frame.
 */
export default function GalaxyDialer() {
  const session = useQuery({ queryKey: ["galaxy-dialer-session"], queryFn: loadSession, staleTime: 5 * 60_000, retry: 1 });
  const [campaign, setCampaign] = useState<string>("");
  const [started, setStarted] = useState(false);
  const [reach, setReach] = useState<"checking" | "ok" | "blocked">("checking");
  const frameRef = useRef<HTMLIFrameElement>(null);
  const posted = useRef(false);

  const data = session.data;
  const campaigns = data?.ok ? data.campaigns : [];
  const chosen = campaign || campaigns[0] || "";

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
  }, [started, data, chosen]);

  const live = started && data?.ok;
  const shell = (body: ReactNode) => (
    <section className="galaxy-dialer" aria-label="Galaxy Dialer">
      <header className="galaxy-dialer__bar">
        {live ? null : <GalaxyLogo className="h-8 w-auto shrink-0" alt="Galaxy Financial" />}
        <h1 className="galaxy-dialer__title">Galaxy <span>Dialer</span></h1>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {live ? <span className="galaxy-dialer__pill galaxy-dialer__pill--live"><i aria-hidden />On the phones · {campaignLabel(chosen)}</span> : null}
          <span className="galaxy-dialer__pill"><ShieldCheck className="size-3.5" aria-hidden />Recorded line</span>
        </div>
      </header>
      {body}
    </section>
  );

  if (session.isLoading) {
    return shell(<div className="galaxy-dialer__hero"><p className="flex items-center gap-2 text-sm text-white/70"><Loader2 className="size-4 animate-spin" aria-hidden />Checking your dialer seat.</p></div>);
  }
  if (session.isError) {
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
      </div>,
    );
  }

  if (started) {
    return shell(
      <>
        <iframe ref={frameRef} name={FRAME_NAME} title="Galaxy Dialer" allow={DIALER_FRAME_ALLOW} className="galaxy-dialer__frame" />
        <p className="galaxy-dialer__foot">Done for the day? Press Log out inside the dialer before you close this tab.</p>
      </>,
    );
  }

  return shell(
    <div className="galaxy-dialer__hero">
      {reach === "blocked" ? (
        <div role="alert" className="space-y-4">
          <p className="galaxy-dialer__headline"><Wifi className="mr-3 inline size-8 align-[-4px]" aria-hidden />This network is not approved yet.</p>
          <p className="galaxy-dialer__sub">Galaxy Dialer only answers networks it knows. Approve the one you are on (it takes a few seconds), then check again.</p>
          <div className="flex flex-wrap gap-3">
            <Button asChild className="galaxy-dialer__start"><a href={DIALER_APPROVE_URL} target="_blank" rel="noopener noreferrer">Approve this network</a></Button>
            <Button variant="outline" className="galaxy-dialer__ghost" onClick={checkReach}>Check again</Button>
          </div>
        </div>
      ) : (
        <>
          <p className="galaxy-dialer__headline">Your leads. Your states.<br /><span>Dial.</span></p>
          <p className="galaxy-dialer__sub">Galaxy Dialer runs right here. No second login, nothing to install.</p>
          <div className="flex flex-wrap items-end gap-4">
            {campaigns.length > 1 ? (
              <div className="space-y-1">
                <p className="text-xs font-bold uppercase tracking-widest text-white/60" id="galaxy-dialer-state-label">State to dial</p>
                <Select value={chosen} onValueChange={setCampaign}>
                  <SelectTrigger className="galaxy-dialer__select w-56" aria-labelledby="galaxy-dialer-state-label"><SelectValue /></SelectTrigger>
                  <SelectContent>{campaigns.map((id) => <SelectItem key={id} value={id}>{campaignLabel(id)}</SelectItem>)}</SelectContent>
                </Select>
              </div>
            ) : (
              <p className="galaxy-dialer__pill galaxy-dialer__pill--state">Dialing · {campaignLabel(chosen)}</p>
            )}
            <Button size="lg" className="galaxy-dialer__start" disabled={reach !== "ok"} onClick={() => setStarted(true)}>
              {reach === "checking" ? <Loader2 className="mr-2 size-5 animate-spin" aria-hidden /> : <PhoneCall className="mr-2 size-5" aria-hidden />}
              {reach === "checking" ? "Checking connection" : "Start dialing"}
            </Button>
          </div>
          <ul className="galaxy-dialer__rules">
            <li>Only states you are licensed in.</li>
            <li>Every call is recorded. Say so first.</li>
            <li>Chrome on a computer, headset on, microphone allowed.</li>
          </ul>
        </>
      )}
    </div>,
  );
}
