import { useEffect, useState, useSyncExternalStore } from "react";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { playSoundEffect, getSoundReadiness, stopSoundEffects } from "@/lib/soundEngine";
import { isSoundEnabled } from "@/lib/soundPreference";
import { isDemoMode, subscribeDemoMode } from "@/lib/demoMode";
import { areDealCelebrationsSuppressed, readCelebrationAgentNames, subscribeDealCelebrationSuppression } from "@/lib/dealCelebrations";
import { isFreshPost, readRealtimeShare, SHARE_CELEBRATION_DURATION_MS, shareHeadline, type SharedDeal } from "@/lib/shareCelebrations";
import { CelebrationSpotlight } from "./CelebrationSpotlight";

type ActiveShare = SharedDeal & { userId: string; names: Record<string, string> };

/**
 * PL-BOB-ADD-SHARE-001: its own takeover when an agent adds a share (comp split)
 * to a deal. Rows arrive under the viewer's RLS (production_can_read_agent), so
 * only people who may see either agent's production see it. Same demo, preview,
 * hidden-tab and suppression gates as the deal and hire streams.
 */
export function ShareCelebrationProvider() {
  const { user, isLoading } = useAuth();
  const { isPreviewing } = useRolePreview();
  const demoMode = useSyncExternalStore(subscribeDemoMode, isDemoMode, isDemoMode);
  const suppressed = useSyncExternalStore(subscribeDealCelebrationSuppression, areDealCelebrationsSuppressed, areDealCelebrationsSuppressed);
  const [active, setActive] = useState<ActiveShare | null>(null);
  const userId = user?.id;

  useEffect(() => {
    setActive(null);
    if (!userId || isLoading || isPreviewing || demoMode) { stopSoundEffects("share"); return; }
    let live = true;
    let dismissTimer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    const blocked = () => !live || isDemoMode() || areDealCelebrationsSuppressed() || document.visibilityState === "hidden";
    const show = async (share: SharedDeal) => {
      if (blocked() || seen.has(share.dealId)) return;
      seen.add(share.dealId);
      const maySound = isSoundEnabled() && getSoundReadiness() === "ready";
      try {
        const ids = [share.writerId, share.partnerId];
        const [deal, agents] = await Promise.all([
          supabase.from("deals").select("posted_at").eq("id", share.dealId).maybeSingle(),
          supabase.from("agents").select("id, display_name").in("id", ids),
        ]);
        if (blocked() || isFreshPost(deal.data?.posted_at, Date.now())) return;
        setActive({ ...share, userId, names: agents.error ? {} : readCelebrationAgentNames(agents.data, ids) });
      } catch {
        // Names are decoration. The split is already saved; show it without them.
        if (blocked()) return;
        setActive({ ...share, userId, names: {} });
      }
      if (maySound) playSoundEffect("share");
      clearTimeout(dismissTimer);
      dismissTimer = setTimeout(() => setActive(null), SHARE_CELEBRATION_DURATION_MS);
    };
    const onHidden = () => { if (document.visibilityState === "hidden") { clearTimeout(dismissTimer); setActive(null); } };
    const unsubscribeSuppression = subscribeDealCelebrationSuppression(() => {
      if (areDealCelebrationsSuppressed()) { clearTimeout(dismissTimer); setActive(null); stopSoundEffects("share"); }
    });
    const channel = supabase.channel(`galaxy-share-celebrations:${userId}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "deal_comp_splits" }, (payload) => {
        const share = readRealtimeShare(payload);
        if (share) void show(share);
      }).subscribe();
    document.addEventListener("visibilitychange", onHidden);
    return () => {
      live = false;
      clearTimeout(dismissTimer);
      stopSoundEffects("share");
      unsubscribeSuppression();
      document.removeEventListener("visibilitychange", onHidden);
      void supabase.removeChannel(channel);
    };
  }, [userId, isLoading, isPreviewing, demoMode]);

  if (!active || active.userId !== userId || isPreviewing || isLoading || demoMode || suppressed) return null;
  const people = [active.writerId, active.partnerId].filter(id => active.names[id]).map(id => ({ id, name: active.names[id] }));
  return (
    <CelebrationSpotlight key={active.dealId} kind="share" people={people} title={shareHeadline(active, active.names)} onDismiss={() => setActive(null)}>
      <p className="share-celebration-detail">Split the deal · both on the board</p>
    </CelebrationSpotlight>
  );
}
