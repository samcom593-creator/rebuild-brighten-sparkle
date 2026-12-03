import { lazy, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { Download, Share2 } from "lucide-react";
import { useAuth } from "@/hooks/useAuth";
import { teamScore } from "@/lib/teamScore";
import { ProducerHighlight } from "@/components/awards/ProducerHighlight";
import { phoenixDay } from "@/lib/brand";
import { Button } from "@/components/ui/button";
import { supabase } from "@/integrations/supabase/client";
import { PosterHeadlineEditor } from "@/components/awards/PosterHeadlineEditor";
import { type HeadlineBox, isHeadlineBox, withPosterEdits, posterDollars } from "@/lib/productionPosterImage";
import "./daily-awards.css";

const AwardsGallery = lazy(() => import("./AwardsGallery"));
const WinPostStudio = lazy(() => import("./WinPostStudio"));
const bucket = () => supabase.storage.from("galaxy-award-posters");
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const formatDay = (day: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "long" }).format(new Date(day + "T12:00:00Z"));
interface Poster { title: string; summary: string; path: string; headlineBox?: HeadlineBox; amountBox?: HeadlineBox; printedAmount?: number; baseAmount?: number; videoPath?: string }

async function editionDays() {
  const { data, error } = await bucket().list("editions", { limit: 31, sortBy: { column: "name", order: "desc" } });
  if (error) throw error;
  return data.filter(entry => /^\d{4}-\d{2}-\d{2}\.json$/.test(entry.name)).map(entry => ({ day: entry.name.slice(0, -5), revision: entry.updated_at }));
}

async function loadEdition(day: string): Promise<{ cards: Poster[]; live: boolean }> {
  const { data, error } = await bucket().download(`editions/${day}.json`);
  if (error) throw error;
  const edition = JSON.parse(await data.text());
  if (!dayPattern.test(day) || edition?.day !== day || !Array.isArray(edition.cards) ||
    (!edition.cards.length && !["live", "final"].includes(edition.stage)) ||
    !edition.cards.every((card: Poster) => card && typeof card.title === "string" && typeof card.summary === "string" &&
      (card.headlineBox === undefined || isHeadlineBox(card.headlineBox)) &&
      (card.baseAmount === undefined || (Number.isFinite(card.baseAmount) && card.baseAmount >= 0 && card.amountBox !== undefined)) &&
      (card.videoPath === undefined || (typeof card.videoPath === "string" && card.videoPath.startsWith(`artwork/${day}/`) &&
        /^[a-f0-9]{64}\.mp4$/.test(card.videoPath.slice(`artwork/${day}/`.length)))) &&
      (card.amountBox === undefined || (isHeadlineBox(card.amountBox) && Number.isFinite(card.printedAmount) && card.printedAmount! >= 0)) &&
      typeof card.path === "string" && card.path.startsWith(`artwork/${day}/`) && /^[a-f0-9]{64}\.png$/.test(card.path.slice(`artwork/${day}/`.length)))) {
    throw new Error("Invalid poster edition");
  }
  return { cards: edition.cards, live: edition.stage === "live" };
}

function PosterCard({ poster, userId, day, studio }: { poster: Poster; userId: string; day: string; studio: boolean }) {
  const box = poster.headlineBox;
  // Older team editions already printed the total and recorded the position of the ribbon below it.
  const printed = poster.summary.match(/^(\$[\d,]+) posted annual premium(?: · ★ First month:|$)/);
  const printedAmount = poster.printedAmount ?? (printed ? Number(printed[1].replace(/[$,]/g, "")) : undefined);
  const originalAmount = poster.baseAmount ?? printedAmount;
  const amountBox = poster.amountBox ?? (box && printed && box.y > 162
    ? { x: 0, y: 162, width: 1080, height: box.y - 162 } : undefined);
  const amount = useQuery({
    queryKey: ["award-poster-amount", userId, day], enabled: Boolean(amountBox), staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("award_poster_amount", { p_day: day });
      if (error) throw error;
      return data;
    },
  });
  const awardTotal = originalAmount === undefined ? undefined : (amount.data ?? teamScore(originalAmount));
  const summary = amountBox && awardTotal !== undefined
    ? poster.summary.replace(/^\$[\d,.]+ (?:posted annual premium|team award · includes \$10,000 team bonus)/,
      posterDollars(awardTotal) + " team award · includes $10,000 team bonus") : poster.summary;
  const headline = useQuery({
    queryKey: ["award-poster-headline", userId, day], enabled: Boolean(box), staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("award_poster_headline", { p_day: day });
      if (error) throw error;
      return data;
    },
  });
  const title = box ? headline.data ?? poster.title : poster.title;
  const original = useQuery({
    queryKey: ["award-poster-image", userId, poster.path],
    queryFn: async () => {
      const { data, error } = await bucket().download(poster.path);
      if (error) throw error;
      if (!data.size || data.type !== "image/png") throw new Error("Poster image unavailable");
      return data;
    }, staleTime: Infinity, retry: 1,
  });
  const headlineEdit = box && title !== poster.title ? { box, text: title } : undefined;
  const amountEdit = amountBox && awardTotal !== undefined && awardTotal !== printedAmount ? { box: amountBox, value: awardTotal } : undefined;
  const edited = Boolean(headlineEdit || amountEdit);
  const editedImage = useQuery({
    queryKey: ["award-poster-edited", userId, poster.path, title, amount.data ?? null], enabled: edited && Boolean(original.data),
    queryFn: () => withPosterEdits(original.data!, { headline: headlineEdit, amount: amountEdit }), staleTime: Infinity, retry: false,
  });
  const waiting = (box && !headline.isSuccess) || (amountBox && !amount.isSuccess);
  const data = waiting ? undefined : edited ? editedImage.data : original.data;
  const isError = original.isError || (box && headline.isError) || (amountBox && amount.isError) || (edited && editedImage.isError);
  const retry = () => {
    if (original.isError) void original.refetch();
    if (amount.isError) void amount.refetch();
    if (headline.isError) void headline.refetch();
    if (editedImage.isError) void editedImage.refetch();
  };
  const [preview, setPreview] = useState<{ blob: Blob; url: string }>();
  const src = data && preview?.blob === data ? preview.url : undefined;
  const [shareError, setShareError] = useState(false);
  useEffect(() => {
    if (!data) return;
    const url = URL.createObjectURL(data);
    setPreview({ blob: data, url });
    return () => URL.revokeObjectURL(url);
  }, [data]);
  const filename = `Galaxy-${day}-${title.replace(/[^\p{L}\p{N}]+/gu, "-")}.png`;
  const file = data && new File([data], filename, { type: "image/png" });
  const canShare = Boolean(file && navigator.canShare?.({ files: [file] }));
  return <figure className="daily-awards__card">
    {src ? <img src={src} alt={`${title}. ${summary}.`} width="1080" height="1350" /> :
      <div className="daily-awards__placeholder">{isError
        ? <Button variant="outline" onClick={retry}>Retry image</Button>
        : <span role="status">Loading poster…</span>}</div>}
    <figcaption>
      <h2>{title}</h2><p>{summary}</p>
      <div className="daily-awards__actions">
        {src && <Button asChild size="sm" variant="outline"><a href={src} download={filename}><Download /> Download PNG</a></Button>}
        {canShare && <Button size="sm" variant="outline" onClick={async () => {
          setShareError(false);
          try { await navigator.share({ files: [file!], title: title }); }
          catch (error) { if (!(error instanceof DOMException && error.name === "AbortError")) setShareError(true); }
        }}><Share2 /> Share</Button>}
      </div>
      {poster.videoPath && <ProducerHighlight path={poster.videoPath} title={poster.title} userId={userId} day={day} />}
      {studio && box && headline.isSuccess && <PosterHeadlineEditor day={day} title={title} saved={headline.data} userId={userId}
        amount={amountBox && amount.isSuccess && originalAmount !== undefined ? { original: originalAmount, saved: amount.data } : undefined} />}
      {shareError && <p role="alert">Sharing failed. Download the PNG to save your copy.</p>}
    </figcaption>
  </figure>;
}

function PosterWall({ userId, studio }: { userId: string; studio: boolean }) {
  const { isAdmin } = useAuth();
  const days = useQuery({ queryKey: ["award-poster-days", userId], queryFn: editionDays, staleTime: 60_000, refetchInterval: 60_000 });
  const [chosen, setChosen] = useState("");
  const selected = days.data?.find(entry => entry.day === chosen) ?? days.data?.[0];
  const day = selected?.day;
  const edition = useQuery({
    queryKey: ["award-poster-edition", userId, day, selected?.revision], enabled: Boolean(day),
    queryFn: () => loadEdition(day!), staleTime: 60_000,
    refetchInterval: query => day === phoenixDay() || query.state.data?.live ? 60_000 : false,
  });
  return <main className="daily-awards">
    <header className="daily-awards__header">
      <div><h1>{studio ? "Win Post Studio" : "Wins & Awards"}</h1>
      {day && <p>{edition.data?.live ? "Day in progress" : "Daily posters"} · <time dateTime={day}>{formatDay(day)}</time></p>}</div>
      {(days.data?.length ?? 0) > 1 && <label>Edition <select value={day} onChange={e => setChosen(e.target.value)}>
        {days.data?.map(({ day: d }) => <option key={d} value={d}>{formatDay(d)}</option>)}
      </select></label>}
    </header>
    {days.isError || edition.isError ? <div role="alert">Daily posters could not be loaded. <Button size="sm" variant="outline" onClick={() => void (days.isError ? days.refetch() : edition.refetch())}>Try again</Button></div>
      : days.isPending || (day && edition.isPending) ? <p role="status">Loading daily posters…</p>
      : !day ? <p>No daily posters are available yet.</p>
      : edition.data?.cards.length === 0 ? <p>No qualifying awards for this date.</p> : null}
    {day && <div className="daily-awards__grid">{edition.data?.cards.map(poster => <PosterCard key={poster.path} poster={poster} day={day} userId={userId} studio={studio && !edition.data.live} />)}</div>}
    <nav aria-label="More recognition">
      {studio ? <>
        <Link to="/awards?view=queue">Posting queue</Link><Link to="/awards?view=cards">Past win cards</Link><Link to="/dashboard/awards">Award wall</Link>
      </> : <>
        <Link to="/dashboard/awards?view=milestones">Milestone archive</Link><Link to="/dashboard/my-plaques">Award history</Link>
        <Link to="/dashboard/leaderboard">Leaderboard</Link>{isAdmin && <Link to="/awards">Win Post Studio</Link>}
      </>}
    </nav>
  </main>;
}

export default function DailyAwards({ studio = false }: { studio?: boolean }) {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const view = params.get("view");
  if (!user) return null;
  if (studio && (view === "cards" || view === "queue")) return <WinPostStudio key={view} initialView={view === "queue" ? "queue" : "studio"} />;
  if (!studio && view === "milestones") return <AwardsGallery />;
  return <PosterWall key={user.id} userId={user.id} studio={studio} />;
}
