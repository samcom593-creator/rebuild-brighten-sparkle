import { useEffect, useState, type ReactNode } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { looseSupabase } from "@/lib/looseSupabase";
import { getAvatarUrl } from "@/components/ui/AgentAvatar";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import "./daily-production-spotlight.css";

type Spotlight = {
  show_on: string;
  day: string;
  producer: { id: string; name: string; ap: number; deals: number; photo_url: string | null };
};

let lastShownKey: string | undefined;
const money = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const dayLabel = new Intl.DateTimeFormat("en-US", { month: "long", day: "numeric", timeZone: "UTC" });

function alreadyShown(key: string) {
  if (lastShownKey === key) return true;
  try {
    return window.localStorage.getItem(key) === "seen";
  } catch {
    return false;
  }
}

export function DailyProductionSpotlight({ fallback = null }: { fallback?: ReactNode } = {}) {
  const { user } = useAuth();
  const today = useBusinessToday();
  const seenKey = user && `galaxy.daily-production-spotlight:${user.id}:${today}`;
  const [active, setActive] = useState<Spotlight | null>(null);
  const [photoFailed, setPhotoFailed] = useState(false);
  const query = useQuery({
    queryKey: ["daily-production-spotlight", user?.id, today],
    enabled: Boolean(seenKey && !alreadyShown(seenKey)),
    staleTime: 5 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const { data, error } = await looseSupabase.rpc<Spotlight>("get_daily_production_spotlight");
      if (error) throw error;
      return data;
    },
  });

  useEffect(() => {
    const result = query.data;
    if (!seenKey || result?.show_on !== today || !result.producer?.name || !(result.producer.ap > 0)) return;
    function showIfVisible() {
      if (!seenKey || !result || document.visibilityState !== "visible" || alreadyShown(seenKey)) return;
      lastShownKey = seenKey;
      try {
        const prefix = seenKey.slice(0, seenKey.lastIndexOf(":") + 1);
        const previous = Object.keys(window.localStorage).filter(key => key.startsWith(prefix) && key !== seenKey);
        previous.forEach(key => window.localStorage.removeItem(key));
        window.localStorage.setItem(seenKey, "seen");
      } catch { // empty-catch-allow:spotlight-remembers-in-memory-when-storage-is-blocked
        // Browser storage may be unavailable. The session still remembers the spotlight.
      }
      setPhotoFailed(false);
      setActive(result);
    }
    showIfVisible();
    document.addEventListener("visibilitychange", showIfVisible);
    return () => document.removeEventListener("visibilitychange", showIfVisible);
  }, [query.data, seenKey, today]);

  useEffect(() => {
    if (!active) return;
    const timeout = window.setTimeout(() => setActive(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [active]);

  if (!user) return null;
  if (!active) {
    const unavailable = query.isError || (query.isSuccess && !query.data);
    return unavailable && seenKey && !alreadyShown(seenKey) ? fallback : null;
  }
  const producer = active.producer;
  const avatar = photoFailed ? null : getAvatarUrl(producer.photo_url);
  return (
    <Dialog open onOpenChange={open => { if (!open) setActive(null); }}>
      <DialogContent className="daily-spotlight p-0">
        <div className="daily-spotlight-portrait" aria-hidden="true">
          {avatar && <img src={avatar} alt="" onError={() => setPhotoFailed(true)} referrerPolicy="no-referrer" />}
        </div>
        <div className="daily-spotlight-copy">
          <img className="daily-spotlight-brand" src="/img/galaxy-financial-logo.webp" alt="Galaxy Financial" />
          <DialogTitle>Top Producer</DialogTitle>
          <p className="daily-spotlight-name">{producer.name}</p>
          <p className="daily-spotlight-ap">{money.format(producer.ap)}</p>
          <DialogDescription>{producer.deals} posted {producer.deals === 1 ? "deal" : "deals"} · {dayLabel.format(new Date(active.day))} · Annual premium</DialogDescription>
        </div>
      </DialogContent>
    </Dialog>
  );
}
