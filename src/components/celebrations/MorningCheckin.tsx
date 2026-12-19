import { useEffect, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { CHECKIN_TODAY_QUERY_KEY, useCheckinToday } from "@/hooks/useCheckinToday";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { OPEN_CHECKIN_EVENT, streakLabel } from "@/lib/agentRhythm";
import { parseStates } from "@/lib/hypeBar";
import { HYPE_BAR_QUERY_KEY } from "./HypeBar";

const dismissKey = (userId: string, day: string) => `galaxy-checkin-later:${userId}:${day}`;
const wholeNumber = (v: string) => /^\d{1,7}$/.test(v.replace(/[$,\s]/g, "")) ? Number(v.replace(/[$,\s]/g, "")) : NaN;

/**
 * MP-HYPE, widened 2026-12-19 (Sam: every agent shows up every morning): the first time any active
 * agent opens the site each day, ask for today's targets. Licensed agents set AP, referral-close and
 * hire goals (and states, if none are on file, which feed the hourly lead refill). Unlicensed agents
 * set study minutes. Settings > Notifications "Morning check-in and huddle reminders" off stops the
 * automatic pop-up; the Home "Today" card can still open it (OPEN_CHECKIN_EVENT).
 */
export default function MorningCheckin() {
  const { user } = useAuth();
  const { isPreviewing } = useRolePreview();
  const qc = useQueryClient();
  const userId = user?.id;
  const [ready, setReady] = useState(false);
  useEffect(() => { const t = window.setTimeout(() => setReady(true), 1_500); return () => window.clearTimeout(t); }, []);

  const status = useCheckinToday(ready && !isPreviewing);

  const s = status.data;
  const [open, setOpen] = useState(false);
  const [ap, setAp] = useState("");
  const [referrals, setReferrals] = useState("");
  const [hires, setHires] = useState("");
  const [states, setStates] = useState("");
  const [study, setStudy] = useState("");
  const [saving, setSaving] = useState(false);
  const [asked, setAsked] = useState(false);

  // The Home "Today" card asks for the dialog; open it once today's status has loaded.
  useEffect(() => {
    const onAsk = () => { setReady(true); setAsked(true); };
    window.addEventListener(OPEN_CHECKIN_EVENT, onAsk);
    return () => window.removeEventListener(OPEN_CHECKIN_EVENT, onAsk);
  }, []);
  useEffect(() => {
    if (asked && s?.eligible && !s.done) { setOpen(true); setAsked(false); }
  }, [asked, s]);

  useEffect(() => {
    if (!userId || !s?.eligible || s.done || !s.day || !s.prompt) return;
    // empty-catch-allow:storage-blocked — private mode blocks storage; we simply ask again.
    try { if (sessionStorage.getItem(dismissKey(userId, s.day))) return; } catch { /* still ask */ }
    // Never stack on the startup leaderboard or a win takeover: wait until the screen is clear.
    const busy = () => Boolean(document.querySelector(".daily-spotlight, .celebration-takeover"));
    if (!busy()) { setOpen(true); return; }
    const poll = window.setInterval(() => { if (!busy()) { window.clearInterval(poll); setOpen(true); } }, 1_000);
    return () => window.clearInterval(poll);
  }, [userId, s]);

  if (!userId || !s?.eligible || s.done) return null;
  const parsedStates = parseStates(states);
  const licensed = s.licensed;
  const apN = licensed ? wholeNumber(ap) : 0, refN = licensed ? wholeNumber(referrals) : 0, hireN = licensed ? wholeNumber(hires) : 0;
  const studyN = licensed ? null : wholeNumber(study);
  const valid = Number.isFinite(apN) && Number.isFinite(refN) && Number.isFinite(hireN)
    && (licensed || (studyN !== null && Number.isFinite(studyN) && studyN > 0 && studyN <= 1440))
    && (!s.needsStates || parsedStates.length > 0);
  const streak = streakLabel(s.streak);

  const later = () => {
    // empty-catch-allow:storage-blocked — "Later" still closes the dialog for this view.
    try { if (s.day) sessionStorage.setItem(dismissKey(userId, s.day), "1"); } catch { /* closes anyway */ }
    setOpen(false);
  };
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    try {
      const { error } = await supabase.rpc("galaxy_submit_checkin" as never, {
        p_ap: apN, p_referrals: refN, p_hires: hireN, p_states: parsedStates.length ? parsedStates : null,
        ...(licensed ? {} : { p_study: studyN }),
      } as never);
      if (error) throw error;
      toast.success("Locked in. Go get it.");
      setOpen(false);
      void qc.invalidateQueries({ queryKey: [CHECKIN_TODAY_QUERY_KEY, userId] });
      void qc.invalidateQueries({ queryKey: [HYPE_BAR_QUERY_KEY] });
    } catch {
      toast.error("Couldn't save your goals. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!next) later(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="pr-8">Good morning{s.firstName ? `, ${s.firstName}` : ""}. Set today's targets.</DialogTitle>
          <DialogDescription>
            {streak ? `${streak}. Keep it going. ` : ""}
            {licensed ? "Momentum is everything. Three numbers, then go dial." : "One number, then study. Team huddle at 10:00 AM Central in Slack."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="grid gap-3">
          {licensed && (<>
          <div className="grid gap-1.5">
            <Label htmlFor="checkin-ap">What's your AP goal today?</Label>
            <Input id="checkin-ap" inputMode="numeric" placeholder="e.g. 3000" value={ap} onChange={(e) => setAp(e.target.value)} autoFocus />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="grid gap-1.5">
              <Label htmlFor="checkin-ref">Referral closes today?</Label>
              <Input id="checkin-ref" inputMode="numeric" placeholder="e.g. 2" value={referrals} onChange={(e) => setReferrals(e.target.value)} />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="checkin-hires">Hires today?</Label>
              <Input id="checkin-hires" inputMode="numeric" placeholder="e.g. 1" value={hires} onChange={(e) => setHires(e.target.value)} />
            </div>
          </div>
          </>)}
          {!licensed && (
            <div className="grid gap-1.5">
              <Label htmlFor="checkin-study">How many minutes will you study today?</Label>
              <Input id="checkin-study" inputMode="numeric" placeholder="e.g. 60" value={study} onChange={(e) => setStudy(e.target.value)} autoFocus />
            </div>
          )}
          {s.needsStates && (
            <div className="grid gap-1.5">
              <Label htmlFor="checkin-states">Which states are you licensed in?</Label>
              <Input id="checkin-states" placeholder="e.g. AZ, TX, FL" value={states} onChange={(e) => setStates(e.target.value)} />
              <p className="text-xs text-muted-foreground">
                {parsedStates.length ? `We'll load your leads for ${parsedStates.join(", ")}.` : "We use these to load leads you can actually close."}
              </p>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-1">
            <Button type="button" variant="ghost" onClick={later}>Later</Button>
            <Button type="submit" disabled={!valid || saving}>{saving ? "Saving…" : "Lock it in"}</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
