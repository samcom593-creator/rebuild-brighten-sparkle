import { useEffect, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { looseSupabase } from "@/lib/looseSupabase";
import { areDealCelebrationsSuppressed } from "@/lib/dealCelebrations";
import { isDemoMode } from "@/lib/demoMode";

export function DealMeteor() {
  const { user } = useAuth();
  const { isPreviewing } = useRolePreview();
  const [meteor, setMeteor] = useState<{ id: string; name: string; userId: string } | null>(null);
  useEffect(() => {
    const userId = user?.id;
    if (!userId || isPreviewing) return;
    let live = true, busy = false;
    let clear: ReturnType<typeof setTimeout>;
    const used = new Set<string>();
    const allowed = () => live && document.visibilityState === "visible" && !isDemoMode() && !areDealCelebrationsSuppressed() &&
      !window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
    const interval = setInterval(async () => {
      if (busy || !allowed()) return;
      busy = true;
      try {
        const { data } = await looseSupabase.rpc<{ id: string; name: string }[]>("recent_team_deal_meteors");
        const next = data?.find(deal => !used.has(deal.id));
        if (next && allowed()) {
          used.add(next.id); setMeteor({ ...next, userId });
          clear = setTimeout(() => setMeteor(null), 6200);
        }
      } finally { busy = false; }
    }, 75000);
    const hide = () => { if (document.hidden) setMeteor(null); };
    document.addEventListener("visibilitychange", hide);
    return () => { live = false; clearInterval(interval); clearTimeout(clear); document.removeEventListener("visibilitychange", hide); };
  }, [user?.id, isPreviewing]);
  if (!meteor || meteor.userId !== user?.id || isPreviewing || isDemoMode() || areDealCelebrationsSuppressed()) return null;
  return <div className="deal-meteor-track" aria-hidden="true"><span className="deal-meteor"><i />{meteor.name}</span></div>;
}
