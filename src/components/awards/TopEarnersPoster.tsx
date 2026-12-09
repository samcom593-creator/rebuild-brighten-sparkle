/**
 * Owner-only card on the Awards wall: the top three earners as a poster to save and post.
 * The owner picks the period, whether dollar amounts print, and where the card sits among the posters.
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SaveAwardMedia } from "@/components/awards/SaveAwardMedia";
import { moneyRpc } from "@/hooks/useMoneyBoard";
import { phoenixDay } from "@/lib/brand";
import { rangeStart } from "@/lib/moneyBoard";
import type { MoneyLeaders } from "@/components/finances/OwnerMoneyLeaders";
import {
  EARNER_RANGES,
  pickPodium,
  podiumAlt,
  podiumDates,
  podiumFilename,
  rangeNoun,
  renderTopEarnersBlob,
  type PodiumSpec,
  type PosterPrefs,
} from "@/lib/topEarnersCard";

interface Props {
  userId: string;
  prefs: PosterPrefs;
  /** How many posters share the wall; the card can sit before any of them or after the last. */
  posters: number;
  position: number;
  onChange: (next: Partial<PosterPrefs>) => void;
}

export default function TopEarnersPoster({ userId, prefs, posters, position, onChange }: Props) {
  const { range, showAmounts } = prefs;
  const today = phoenixDay();
  const start = rangeStart(range, today);
  const board = useQuery({
    // Shared with the owner money board on Home, so the two never ask twice or disagree.
    queryKey: ["galaxy-owner-money-leaders", userId, start, today],
    queryFn: () => moneyRpc<MoneyLeaders>("galaxy_owner_money_leaders", { p_start: start, p_end: today }),
    staleTime: 60_000, retry: 1,
  });
  const podium = useMemo(() => pickPodium(board.data?.earners ?? []), [board.data]);
  const ids = useMemo(() => podium.map((e) => e.id), [podium]);
  const photos = useQuery({
    queryKey: ["galaxy-owner-agent-photos", userId, ids.join(",")], enabled: ids.length > 0,
    queryFn: async () => (await moneyRpc<Record<string, string> | null>("galaxy_owner_agent_photos", { p_ids: ids })) ?? {},
    staleTime: 10 * 60_000, retry: false,
  });
  // A photo lookup that fails costs the photos, never the poster.
  const photosSettled = ids.length === 0 || photos.isSuccess || photos.isError;
  const spec: PodiumSpec = useMemo(() => ({ range, start, end: today, earners: podium, showAmounts }), [range, start, today, podium, showAmounts]);
  const image = useQuery({
    queryKey: ["top-earners-poster", userId, spec, photos.data ?? null], enabled: podium.length > 0 && photosSettled,
    queryFn: () => renderTopEarnersBlob(spec, photos.data ?? {}), staleTime: Infinity, retry: false,
  });

  const blob = podium.length > 0 ? image.data : undefined;
  const [preview, setPreview] = useState<{ blob: Blob; url: string }>();
  const src = blob && preview?.blob === blob ? preview.url : undefined;
  useEffect(() => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    setPreview({ blob, url });
    return () => URL.revokeObjectURL(url);
  }, [blob]);

  const failed = board.isError || image.isError;
  const retry = () => { void (board.isError ? board.refetch() : image.refetch()); };
  const noun = rangeNoun(range);
  return <figure className="daily-awards__card" data-owner-card="top-earners">
    {src ? <img src={src} alt={podiumAlt(spec)} width="1080" height="1350" /> :
      <div className="daily-awards__placeholder">{failed
        ? <Button variant="outline" onClick={retry}>Retry top earners</Button>
        : board.isSuccess && podium.length === 0 ? <span>No earnings posted {noun} yet.</span>
        : <span role="status">Loading top earners…</span>}</div>}
    <figcaption>
      <h2>Top earners {noun}</h2>
      <p>{podiumDates(start, today)} · Only you see this card.</p>
      <div className="daily-awards__actions" role="group" aria-label="Top earners period">
        {EARNER_RANGES.map((r) => <Button key={r.id} size="sm" variant={r.id === range ? "default" : "outline"}
          aria-pressed={r.id === range} onClick={() => onChange({ range: r.id })}>{r.label}</Button>)}
      </div>
      <label className="daily-awards__check">
        <input type="checkbox" checked={showAmounts} onChange={(e) => onChange({ showAmounts: e.target.checked })} />
        Print dollar amounts on the poster
      </label>
      {src && blob && <SaveAwardMedia blob={blob} url={src} filename={podiumFilename(range, today)} />}
      {posters > 0 && <div className="daily-awards__actions" role="group" aria-label="Top earners position">
        <Button size="sm" variant="outline" disabled={position <= 0} onClick={() => onChange({ position: position - 1 })}>
          <ArrowLeft /> Move earlier
        </Button>
        <Button size="sm" variant="outline" disabled={position >= posters} onClick={() => onChange({ position: position + 1 })}>
          Move later <ArrowRight />
        </Button>
      </div>}
    </figcaption>
  </figure>;
}
