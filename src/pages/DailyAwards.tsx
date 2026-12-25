import { lazy, Suspense, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { SaveAwardMedia } from "@/components/awards/SaveAwardMedia";
import { useAuth } from "@/hooks/useAuth";
import { teamScore } from "@/lib/teamScore";
import { ProducerHighlight } from "@/components/awards/ProducerHighlight";
import { phoenixDay } from "@/lib/brand";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { TONE_CLASS } from "@/lib/tones";
import { supabase } from "@/integrations/supabase/client";
import { PosterHeadlineEditor } from "@/components/awards/PosterHeadlineEditor";
import { type HeadlineBox, isHeadlineBox, withPosterEdits, posterDollars } from "@/lib/productionPosterImage";
import { clampPosition, readPosterPrefs, writePosterPrefs, type PosterPrefs } from "@/lib/topEarnersCard";
import "./daily-awards.css";

const TopEarnersPoster = lazy(() => import("@/components/awards/TopEarnersPoster"));

const AwardsGallery = lazy(() => import("./AwardsGallery"));
const WinPostStudio = lazy(() => import("./WinPostStudio"));
const bucket = () => supabase.storage.from("galaxy-award-posters");
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const formatDay = (day: string) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", dateStyle: "long" }).format(new Date(day + "T12:00:00Z"));
type Period = "daily" | "weekly" | "monthly";
const albumFolder = (period: Period) => period === "daily" ? "editions" : period;
interface Poster { leader?: boolean; producerId?: string; title: string; summary: string; path: string; headlineBox?: HeadlineBox; amountBox?: HeadlineBox; recognition?: { box: HeadlineBox; amount: number }; printedAmount?: number; baseAmount?: number; videoPath?: string }

async function editionDays(period: Period, includeLiveWeek: boolean, today: string) {
  const { data, error } = await bucket().list(albumFolder(period), { limit: period === "weekly" ? 64 : 31, sortBy: { column: "name", order: "desc" } });
  if (error) throw error;
  const days = new Map<string, { day: string; revision: string; liveWeek: boolean }>();
  const lastDay = new Date(today + "T12:00:00Z");
  lastDay.setUTCDate(lastDay.getUTCDate() + (7 - lastDay.getUTCDay()) % 7);
  const currentEnd = lastDay.toISOString().slice(0, 10);
  for (const entry of data) {
    const match = /^(\d{4}-\d{2}-\d{2})(\.live)?\.json$/.exec(entry.name);
    if (!match) continue;
    const [, day, live] = match;
    if (live && (!includeLiveWeek || day !== currentEnd || days.has(day))) continue;
    days.set(day, { day, revision: entry.updated_at, liveWeek: Boolean(live) });
  }
  return [...days.values()].sort((a, b) => b.day.localeCompare(a.day)).slice(0, 31);
}

async function loadEdition(day: string, period: Period, liveWeek: boolean): Promise<{ cards: Poster[]; live: boolean }> {
  const { data, error } = await bucket().download(`${albumFolder(period)}/${day}${liveWeek ? ".live" : ""}.json`);
  if (error) throw error;
  const edition = JSON.parse(await data.text());
  const prefix = period === "daily" ? `artwork/${day}/` : `artwork/${period}/${day}/`;
  if ((liveWeek && edition?.stage !== "live") || (edition?.period ?? "daily") !== period || !dayPattern.test(day) || edition?.day !== day || !Array.isArray(edition.cards) ||
    (!edition.cards.length && !["live", "final"].includes(edition.stage)) ||
    !edition.cards.every((card: Poster) => card && typeof card.title === "string" && typeof card.summary === "string" &&
      (card.headlineBox === undefined || isHeadlineBox(card.headlineBox)) &&
      (card.recognition === undefined || (card.recognition && isHeadlineBox(card.recognition.box) && Number.isFinite(card.recognition.amount) && card.recognition.amount >= 0)) &&
      (card.baseAmount === undefined || (Number.isFinite(card.baseAmount) && card.baseAmount >= 0 && card.amountBox !== undefined)) &&
      (card.videoPath === undefined || (typeof card.videoPath === "string" && card.videoPath.startsWith(prefix) &&
        /^[a-f0-9]{64}\.mp4$/.test(card.videoPath.slice(prefix.length)))) &&
      (card.amountBox === undefined || (isHeadlineBox(card.amountBox) && Number.isFinite(card.printedAmount) && card.printedAmount! >= 0)) &&
      typeof card.path === "string" && card.path.startsWith(prefix) && /^[a-f0-9]{64}\.png$/.test(card.path.slice(prefix.length)))) {
    throw new Error("Invalid poster edition");
  }
  return { cards: edition.cards, live: edition.stage === "live" };
}

function PosterCard({ poster, userId, day, studio }: { poster: Poster; userId: string; day: string; studio: boolean }) {
  const box = poster.headlineBox;
  // Older team editions already printed the total and recorded the position of the ribbon below it.
  const printed = poster.summary.match(/^(\$[\d,]+) posted annual premium(?: · ★ First month:|$)/);
  const printedAmount = poster.recognition?.amount ?? poster.printedAmount ?? (printed ? Number(printed[1].replace(/[$,]/g, "")) : undefined);
  const printedAward = Boolean(poster.recognition) || (poster.printedAmount !== undefined && /(?:team award|recognition total)/i.test(poster.summary));
  const baseAmount = poster.baseAmount ?? printedAmount;
  const editionTotal = printedAward ? printedAmount : baseAmount === undefined ? undefined : teamScore(baseAmount);
  const amountBox = poster.recognition?.box ?? poster.amountBox ?? (box && printed && box.y > 162
    ? { x: 0, y: 162, width: 1080, height: box.y - 162 } : undefined);
  const amount = useQuery({
    queryKey: ["award-poster-amount", userId, day], enabled: Boolean(amountBox), staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("award_poster_amount", { p_day: day });
      if (error) throw error;
      return data;
    },
  });
  const awardTotal = amount.data ?? editionTotal;
  const displaySummary = poster.summary
    .replace(/ · includes? \$10,000(?:\.00)? (?:team )?bonus/gi, "")
    .replace(/ · \$[\d,.]+ posted annual premium \+ \$[\d,.]+ team bonus/gi, "");
  const cleanedSummary = displaySummary.replace(/team award(?: total)?/gi, "recognition total");
  const summary = amountBox && awardTotal !== undefined
    ? cleanedSummary.replace(/^\$[\d,.]+ (?:posted annual premium|recognition total)/,
      posterDollars(awardTotal) + " recognition total") : cleanedSummary;
  const headline = useQuery({
    queryKey: ["award-poster-headline", userId, day], enabled: Boolean(box), staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await supabase.rpc("award_poster_headline", { p_day: day });
      if (error) throw error;
      return data;
    },
  });
  const rawTitle = box ? headline.data ?? poster.title : poster.title;
  const title = /^(?:One Day Production|(?:\$100,000 )?(?:Weekly |Monthly )?Team Award)$/i.test(rawTitle) ? "Team production" : rawTitle;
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
  useEffect(() => {
    if (!data) return;
    const url = URL.createObjectURL(data);
    setPreview({ blob: data, url });
    return () => URL.revokeObjectURL(url);
  }, [data]);
  const filename = `Galaxy-${day}-${title.replace(/[^\p{L}\p{N}]+/gu, "-")}.png`;
  return <figure className="daily-awards__card">
    {src ? <img src={src} alt={`${title}. ${summary}.`} width="1080" height="1350" /> :
      <div className="daily-awards__placeholder">{isError
        ? <Button variant="outline" onClick={retry}>Retry image</Button>
        : <span role="status">Loading poster…</span>}</div>}
    <figcaption>
      <h2>{title}</h2><p>{summary}</p>
      {src && data && <SaveAwardMedia blob={data} url={src} filename={filename} />}
      {poster.videoPath && <ProducerHighlight path={poster.videoPath} title={poster.title} userId={userId} day={day} />}
      {studio && box && headline.isSuccess && <PosterHeadlineEditor day={day} title={title} saved={headline.data} userId={userId}
        amount={amountBox && amount.isSuccess && editionTotal !== undefined ? { original: editionTotal, saved: amount.data } : undefined} />}
    </figcaption>
  </figure>;
}

function PosterWall({ userId, studio }: { userId: string; studio: boolean }) {
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const monday = params.get("view") === "monday";
  const requested = params.get("period");
  const period: Period = monday ? "weekly" : requested === "weekly" || requested === "monthly" ? requested : "daily";
  const requestedDay = params.get("day") ?? "";
  const producer = params.get("producer");
  const label = monday ? "Galaxy Monday Overview" : period === "weekly" ? "Weekly achievements" : period === "monthly" ? "Monthly achievements" : "Daily posters";
  const today = phoenixDay();
  const includeLiveWeek = period === "weekly" && !monday;
  const days = useQuery({ queryKey: ["award-poster-days", userId, period, includeLiveWeek, today], queryFn: () => editionDays(period, includeLiveWeek, today), staleTime: 60_000, refetchInterval: 60_000 });
  const chosen = dayPattern.test(requestedDay) ? requestedDay : "";
  const selected = chosen ? days.data?.find(entry => entry.day === chosen) : days.data?.[0];
  const day = chosen || selected?.day;
  const changeDay = (value: string) => { const next = new URLSearchParams(params); next.set("day", value); setParams(next); };
  const base = studio ? "/awards" : "/dashboard/awards";
  const liveWeek = selected?.liveWeek ?? false;
  const edition = useQuery({
    queryKey: ["award-poster-edition", userId, period, day, liveWeek, selected?.revision], enabled: Boolean(day && days.isSuccess),
    queryFn: () => loadEdition(day!, period, liveWeek), staleTime: 60_000,
    refetchInterval: query => day === phoenixDay() || query.state.data?.live ? 60_000 : false,
  });
  const cards = day ? edition.data?.cards.filter(card => (!monday || card.leader) && (!producer || card.producerId === producer)) ?? [] : [];
  // Owner only, and never on the Monday overview (the page shown to the whole team) or one producer's page.
  const earnersCard = isAdmin && !monday && !producer;
  const [earnerPrefs, setEarnerPrefs] = useState<PosterPrefs>(() => readPosterPrefs(userId));
  const earnersAt = clampPosition(earnerPrefs.position, cards.length);
  const changeEarners = (next: Partial<PosterPrefs>) => {
    const merged = { ...earnerPrefs, ...next, position: clampPosition(next.position ?? earnersAt, cards.length) };
    setEarnerPrefs(merged);
    writePosterPrefs(userId, merged);
  };
  const posterCard = (poster: Poster) => <PosterCard key={poster.path} poster={poster} day={day!} userId={userId} studio={studio && !edition.data?.live} />;
  return <main className="daily-awards">
    <header className="daily-awards__header">
      <div><h1>{monday ? label : studio ? "Win Post Studio" : "Wins & Awards"}</h1>
      {day && <p>{liveWeek ? "Week in progress · Week ending" : edition.data?.live ? "Day in progress" : period === "weekly" ? "Week ending" : period === "monthly" ? "Month ending" : label} · <time dateTime={day}>{formatDay(day)}</time></p>}</div>
      {(days.data?.length ?? 0) > 1 && <label>Edition <select value={day} onChange={e => changeDay(e.target.value)}>
        {chosen && !selected && <option value={chosen}>{formatDay(chosen)}</option>}
        {days.data?.map(({ day: d }) => <option key={d} value={d}>{formatDay(d)}</option>)}
      </select></label>}
    </header>
    {/* The same segmented control as the Leaderboard's time window, as links: the open period is marked. */}
    <nav aria-label="Award periods" className="daily-awards__periods rounded-xl border border-border bg-card p-1">
      {([["daily", base, "Daily"], ["weekly", base + "?period=weekly", "Weekly"], ["monthly", base + "?period=monthly", "Monthly"], ["monday", base + "?view=monday", "Galaxy Monday Overview"]] as const).map(([key, to, text]) => {
        const open = monday ? key === "monday" : key === period;
        return <Link key={key} to={to} aria-current={open ? "page" : undefined}
          className={cn("min-h-11 select-none whitespace-nowrap rounded-lg px-3 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)] sm:text-[15px]",
            open ? cn(TONE_CLASS.gold.soft, "text-foreground") : "text-muted-foreground hover:bg-muted/50 hover:text-foreground")}>{text}</Link>;
      })}
    </nav>
    {days.isError || edition.isError ? <div role="alert">Daily posters could not be loaded. <Button size="sm" variant="outline" onClick={() => void (days.isError ? days.refetch() : edition.refetch())}>Try again</Button></div>
      : days.isPending || (day && edition.isPending) ? <p role="status">Loading daily posters…</p>
      : !day ? <p>{period === "daily" ? "No daily posters are available yet." : period === "weekly" && !monday ? "Weekly awards appear with the first qualifying result." : "Awards appear after the period closes."}</p>
      : edition.data?.cards.length === 0 ? <p>No qualifying awards for this date.</p> : null}
    {(day || earnersCard) && <div className="daily-awards__grid">
      {cards.slice(0, earnersAt).map(posterCard)}
      {earnersCard && <Suspense fallback={null}>
        <TopEarnersPoster userId={userId} prefs={earnerPrefs} posters={cards.length} position={earnersAt} onChange={changeEarners} />
      </Suspense>}
      {cards.slice(earnersAt).map(posterCard)}
    </div>}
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
