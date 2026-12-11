import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/hooks/useAuth";
import { useRolePreview } from "@/hooks/useRolePreview";
import { phoenixDay } from "@/lib/brand";
import "./weekly-winner-welcome.css";

type Card = { producerId?: string; honor?: string; title?: string; summary?: string; path?: string; leader?: boolean };
type Shown = { day: string; honor: string; summary: string; url: string; leader: boolean };
const bucket = () => supabase.storage.from("galaxy-award-posters");
const seenKey = (userId: string, day: string) => `galaxy-weekly-winner:${userId}:${day}`;
const PATH_RE = /^artwork\/weekly\/\d{4}-\d{2}-\d{2}\/[a-f0-9]{64}\.png$/;

/** MP-HYPE: the first time a weekly award winner opens the site after the week closes, fly their plaque in. */
export default function WeeklyWinnerWelcome() {
  const { user } = useAuth();
  const { isPreviewing } = useRolePreview();
  const [shown, setShown] = useState<Shown | null>(null);
  const userId = user?.id;

  useEffect(() => {
    if (!userId || isPreviewing) return;
    let live = true;
    let objectUrl: string | null = null;
    const timer = window.setTimeout(async () => {
      try {
        const today = phoenixDay();
        const { data: files, error } = await bucket().list("weekly", { limit: 8, sortBy: { column: "name", order: "desc" } });
        if (error || !live) return;
        const day = files?.map(f => /^(\d{4}-\d{2}-\d{2})\.json$/.exec(f.name)?.[1]).find((d): d is string => Boolean(d) && d! < today);
        if (!day) return;
        const ageDays = (Date.parse(today + "T12:00:00Z") - Date.parse(day + "T12:00:00Z")) / 86_400_000;
        if (ageDays > 6) return;
        try { if (localStorage.getItem(seenKey(userId, day))) return; } catch { return; }
        const [{ data: mine }, edition] = await Promise.all([
          supabase.from("agents").select("id").eq("user_id", userId),
          bucket().download(`weekly/${day}.json`),
        ]);
        if (!live || edition.error || !mine?.length) return;
        const ids = new Set(mine.map(row => row.id as string));
        const parsed = JSON.parse(await edition.data.text()) as { day?: string; cards?: Card[] };
        if (parsed.day !== day) return;
        const card = parsed.cards?.find(c => c.producerId && ids.has(c.producerId) && typeof c.path === "string" && PATH_RE.test(c.path));
        if (!card?.path) return;
        const image = await bucket().download(card.path);
        if (!live || image.error) return;
        objectUrl = URL.createObjectURL(image.data);
        // empty-catch-allow:storage-blocked — the welcome may repeat once; harmless.
        try { localStorage.setItem(seenKey(userId, day), "1"); } catch { /* shown anyway */ }
        setShown({ day, honor: card.honor ?? "Weekly Achievement", summary: card.summary ?? "", url: objectUrl, leader: Boolean(card.leader) });
      // empty-catch-allow:optional-delight — a missing edition or image must never error the page.
      } catch {
        // Optional delight: never block or error the page.
      }
    }, 2_500);
    return () => { live = false; window.clearTimeout(timer); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [userId, isPreviewing]);

  useEffect(() => {
    if (!shown) return;
    const t = window.setTimeout(() => setShown(null), 12_000);
    return () => window.clearTimeout(t);
  }, [shown]);

  if (!shown) return null;
  return (
    <aside className={`weekly-winner${shown.leader ? " weekly-winner--leader" : ""}`} role="dialog" aria-label={shown.honor}>
      <div className="weekly-winner__sparks" aria-hidden="true">
        {/* stable-key-allow:fixed-decorative-sparks */}
        {Array.from({ length: 10 }, (_, i) => <i key={i} style={{ ["--i" as string]: i }} />)}
      </div>
      <img src={shown.url} alt={`${shown.honor} plaque`} className="weekly-winner__plaque" />
      <div className="weekly-winner__text">
        <strong>{shown.leader ? "🏆 " : "🏅 "}{shown.honor}</strong>
        <span>{shown.summary}</span>
        <div className="weekly-winner__actions">
          <Link to="/dashboard/awards?period=weekly" onClick={() => setShown(null)}>Save &amp; share</Link>
          <button type="button" onClick={() => setShown(null)}>Close</button>
        </div>
      </div>
    </aside>
  );
}
