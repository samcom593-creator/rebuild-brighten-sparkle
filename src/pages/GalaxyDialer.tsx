import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, PhoneCall, ShieldCheck, Wifi } from "lucide-react";
import { Button } from "@/components/ui/button";
import { GlassCard } from "@/components/ui/glass-card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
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

  const header = (
    <PageHeader
      eyebrow="Pilot"
      icon={<PhoneCall className="size-5" aria-hidden />}
      title="Galaxy Dialer"
      subtitle="Your calls run right here in the browser. Keep this tab open while you are on the phones."
    />
  );

  if (session.isLoading) {
    return <div className="space-y-4">{header}<p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="size-4 animate-spin" aria-hidden />Checking your dialer access.</p></div>;
  }
  if (session.isError) {
    return (
      <div className="space-y-4">{header}
        <EmptyState variant="warning" icon={<PhoneCall className="size-6" aria-hidden />} title="The dialer did not load"
          description="We could not check your dialer access. Nothing was dialed." actions={<Button onClick={() => void session.refetch()}>Try again</Button>} />
      </div>
    );
  }
  if (!data?.ok || campaigns.length === 0) {
    return (
      <div className="space-y-4">{header}
        <EmptyState icon={<PhoneCall className="size-6" aria-hidden />} title="Galaxy Dialer is in a small pilot"
          description="A few agents are testing it first. You will see it here as soon as your seat is switched on. Keep dialing where you dial today." />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {header}
      {!started ? (
        <GlassCard className="space-y-4 p-5">
          {reach === "blocked" ? (
            <div role="alert" className="space-y-3">
              <p className="flex items-center gap-2 font-semibold"><Wifi className="size-4" aria-hidden />This network is not approved for the dialer yet</p>
              <p className="text-sm text-muted-foreground">The dialer only answers networks it knows. Approve the one you are on (it takes a few seconds), then check again.</p>
              <div className="flex flex-wrap gap-2">
                <Button asChild><a href={DIALER_APPROVE_URL} target="_blank" rel="noopener noreferrer">Approve this network</a></Button>
                <Button variant="outline" onClick={checkReach}>Check again</Button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-end gap-3">
                {campaigns.length > 1 ? (
                  <div className="space-y-1">
                    <p className="text-sm font-medium" id="galaxy-dialer-state-label">State to dial</p>
                    <Select value={chosen} onValueChange={setCampaign}>
                      <SelectTrigger className="w-56" aria-labelledby="galaxy-dialer-state-label"><SelectValue /></SelectTrigger>
                      <SelectContent>{campaigns.map((id) => <SelectItem key={id} value={id}>{campaignLabel(id)}</SelectItem>)}</SelectContent>
                    </Select>
                  </div>
                ) : (
                  <p className="text-sm"><span className="text-muted-foreground">Dialing: </span><span className="font-semibold">{campaignLabel(chosen)}</span></p>
                )}
                <Button size="lg" disabled={reach !== "ok"} onClick={() => setStarted(true)}>
                  {reach === "checking" ? <Loader2 className="mr-2 size-4 animate-spin" aria-hidden /> : <PhoneCall className="mr-2 size-4" aria-hidden />}
                  {reach === "checking" ? "Checking connection" : "Start dialing"}
                </Button>
              </div>
              <ul className="space-y-1 text-sm text-muted-foreground">
                <li className="flex items-center gap-2"><ShieldCheck className="size-4 shrink-0" aria-hidden />You only get leads in states where you hold a licence. Every call is recorded.</li>
                <li>Use Chrome on a computer with a headset. Allow the microphone when Chrome asks.</li>
                <li>When you finish, press LOGOUT inside the dialer before closing the tab.</li>
              </ul>
            </>
          )}
        </GlassCard>
      ) : (
        <iframe
          ref={frameRef}
          name={FRAME_NAME}
          title="Galaxy Dialer"
          allow={DIALER_FRAME_ALLOW}
          className="h-[calc(100vh-190px)] min-h-[680px] w-full rounded-xl border border-border bg-white"
        />
      )}
    </div>
  );
}
