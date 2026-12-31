import { TeamRecognitionTotal } from "@/components/leaderboard/TeamRecognitionTotal";
import { OwnerReportedPendingDeals, useOwnerReportedPendingDeals } from "@/components/leaderboard/OwnerReportedPendingDeals";
import { ProductionMilestone } from "@/components/dashboard/ProductionMilestone";
/**
 * Leaderboard (/dashboard/leaderboard, OVERHAUL-leaderboards 2026-10-29).
 *
 * One question: who is selling the most, and where do I stand? Sam's three rules for it
 * (master prompt 311, item 5):
 *   - Lead spend is gone. Leads are company-funded, so "Lead spend $0" and "After leads" (the
 *     same number as Est. income) sat on every row and in a strip above the board.
 *   - Nobody under $5,000 for the month is ranked or counted, and the board says so.
 *   - Teammates cheer each other's rows, and the whole team sees who cheered.
 *
 * Everything on the sales board comes from one read, leaderboard_team_board() (useTeamBoard),
 * and its numbers from src/lib/leaderboardBoard.ts, so the four numbers on top and the rows
 * under them are the same rows. The server sets the estimate basis for each viewer.
 *
 * Gone from this page, on purpose: the all-time-source hero (its prior month read a different
 * view than the board), the Top Producing Leg tab (it read the retired AgentLink snapshot and
 * failed with a permission error for everyone, Sam included), the Activity tab (it added hours,
 * presentations and dialer calls into one number and read at most 1,000 dialer rows of 7,867 in
 * October), the Custom range (the $5,000 bar is a calendar-month rule), and the diagnostic empty
 * card. Leaders (admin, managers, agency owners) keep the Recruiting and Referrals boards.
 */
import { Fragment, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Link, useSearchParams } from "react-router-dom";
import { ArrowRight, Building2, ChevronRight, DollarSign, PartyPopper, Target, TrendingUp, Trophy, UserPlus, Users } from "lucide-react";
import { toast } from "sonner";
import { PageHeader } from "@/components/ui/page-header";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { QueryState, describeQuery, errorMessage } from "@/components/ui/query-state";
import { TonePill, ToneBubble } from "@/components/ui/delight/ToneBubble";
import { LiveRankMovement, ProductionTrack, RankMovement } from "@/components/leaderboard/Standing";
import { Podium } from "@/components/leaderboard/Podium";
import { YourPositionCard } from "@/components/leaderboard/YourPositionCard";
import { CountUp } from "@/components/ui/delight/CountUp";
import { RevealList } from "@/components/ui/delight/Reveal";
import { GrowScoreboard, type ScoreTile } from "@/components/recruiting/GrowScoreboard";
import { useAuth } from "@/hooks/useAuth";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { useProductionRealtime } from "@/hooks/useProductionRealtime";
import { useSetCheer, useTeamBoard } from "@/hooks/useTeamBoard";
import { useAgencyGrowthBoard, useRecruitingBoard } from "@/hooks/useRecruitingBoard";
import { celebrate } from "@/lib/celebrate";
import { BUSINESS_TIMEZONE } from "@/lib/dateUtils";
import { BoardPodium } from "@/components/competition/BoardPodium";
import { personInitials } from "@/lib/personInitials";
import { TONE_CLASS, type Tone } from "@/lib/tones";
import { cn } from "@/lib/utils";
import {
  BOARD_WINDOWS,
  DEFAULT_BOARD_WINDOW,
  boardMonthStart,
  boardRule,
  boardTiles,
  canCheer,
  cheerLine,
  customBoardInstants,
  customBoardRange,
  customRangeError,
  customRangePhrase,
  emptyBoardText,
  formatMoney,
  formatPostedAP,
  formatTileMoney,
  isBoardWindow,
  isValidCustomRange,
  monthName,
  plural,
  rankTone,
  recruitingFacts,
  rowFacts,
  windowPhrase,
  type BoardTile,
  type BoardWindow,
  type RecruitingKind,
  type TeamBoard,
  type TeamBoardRow,
} from "@/lib/leaderboardBoard";

import "@/styles/growth-leaderboard.css";

type BoardKind = "sales" | "agency" | RecruitingKind;

/** While a board loads it keeps a screen of room, so the referral card under it starts below the fold and is not seen jumping. */
const loadingRoom = (query: { isPending: boolean }) => (query.isPending ? "min-h-screen" : undefined);


const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const TILE_ICON: Record<BoardTile["key"], ReactNode> = {
  rank: <Trophy />,
  sales: <DollarSign />,
  next: <TrendingUp />,
  team: <Users />,
};

const formatRank = (n: number) => `#${n.toLocaleString("en-US")}`;

/**
 * Today · This week · This month · Last month, as one radio group: Tab lands on the picked
 * window, the arrow keys move the pick the way native radios do.
 */
/** Phones: one 44px control row above the ranks, a Board select and a Time window select side by side. */
const BOARD_CHOICES: ReadonlyArray<{ key: string; label: string }> = [
  { key: "sales", label: "Sales" },
  { key: "recruiting", label: "Reps" },
  { key: "agency", label: "Agency" },
  { key: "referrals", label: "Recruiting referrals" },
];

function PhoneControls({
  window: windowValue,
  onWindow,
  board,
  onBoard,
  showBoard,
}: {
  window: BoardWindow;
  onWindow: (w: BoardWindow) => void;
  board: string;
  onBoard: (value: string) => void;
  showBoard: boolean;
}) {
  const selectClass =
    "min-h-11 w-full min-w-0 rounded-lg border border-border bg-card px-3 text-sm font-semibold text-foreground focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]";
  return (
    <div className="flex gap-2">
      {showBoard ? (
        <select aria-label="Board" value={board} onChange={(e) => onBoard(e.target.value)} className={selectClass}>
          {BOARD_CHOICES.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
        </select>
      ) : null}
      <select aria-label="Time window" value={windowValue} onChange={(e) => onWindow(e.target.value as BoardWindow)} className={selectClass}>
        {BOARD_WINDOWS.map((w) => <option key={w.key} value={w.key}>{w.label}</option>)}
      </select>
    </div>
  );
}

function WindowSwitch({ value, onChange }: { value: BoardWindow; onChange: (w: BoardWindow) => void }) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const move = (from: number, step: number) => {
    const next = (from + step + BOARD_WINDOWS.length) % BOARD_WINDOWS.length;
    onChange(BOARD_WINDOWS[next].key);
    refs.current[next]?.focus();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      move(index, 1);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      move(index, -1);
    }
  };
  return (
    // Phones: every row is filled (three, then two), so the last row is never a ragged half; from 768px, one row.
    <div role="radiogroup" aria-label="Time window" className="flex w-full flex-wrap gap-1 rounded-xl border border-border bg-card p-1 md:inline-grid md:w-auto md:grid-cols-5">
      {BOARD_WINDOWS.map((w, index) => {
        const checked = w.key === value;
        return (
          <button
            key={w.key}
            ref={(el) => { refs.current[index] = el; }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            onKeyDown={(event) => onKeyDown(event, index)}
            onClick={() => onChange(w.key)}
            className={cn(
              "min-h-11 flex-[1_1_30%] select-none whitespace-nowrap rounded-lg px-1.5 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)] sm:px-3 sm:text-[15px] md:min-h-10",
              checked ? cn(TONE_CLASS.gold.soft, "text-foreground") : "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
            )}
          >
            {w.label}
          </button>
        );
      })}
    </div>
  );
}

/** Facts joined by a middle dot. A fact never breaks across lines, and the dot stays with the fact before it. */
function FactLine({ facts, className }: { facts: string[]; className?: string }) {
  return (
    <p className={cn("text-sm leading-5 text-muted-foreground", className)}>
      {facts.map((fact, i) => (
        <Fragment key={fact}>
          <span className="whitespace-nowrap">{i < facts.length - 1 ? `${fact} ·` : fact}</span>
          {i < facts.length - 1 ? " " : null}
        </Fragment>
      ))}
    </p>
  );
}

/** A face: the photo when there is one and it loads, else initials. Decorative; the name is beside it. */
function Face({ name, url }: { name: string | null; url: string | null }) {
  const [broken, setBroken] = useState(false);
  if (url && !broken) {
    return <img src={url} alt="" loading="lazy" onError={() => setBroken(true)} className="h-10 w-10 shrink-0 rounded-full border border-border object-cover" />;
  }
  return (
    <span aria-hidden="true" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-muted text-sm font-semibold text-muted-foreground">
      {personInitials(name, "—")}
    </span>
  );
}

/** The place on the board, in its podium tone for the first three. The number is the word. */
function RankMark({ rank }: { rank: number }) {
  const tone: Tone | null = rankTone(rank);
  return (
    <span
      className={cn(
        "standing-rank flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-[15px] font-bold tabular-nums",
        tone ? cn("border", TONE_CLASS[tone].soft, TONE_CLASS[tone].text, TONE_CLASS[tone].border) : "text-muted-foreground",
      )}
    >
      <span className="sr-only">Rank </span>
      {rank.toLocaleString("en-US")}
    </span>
  );
}

function PersonName({ name, agentId, linkable }: { name: string | null; agentId: string | null; linkable: boolean }) {
  const shown = name ?? "—";
  if (linkable && agentId && UUID.test(agentId)) {
    return (
      <Link
        to={`/dashboard/profile?agentId=${encodeURIComponent(agentId)}`}
        // Phones give every link a 44px target (src/index.css); the negative margin keeps that target
        // without pushing the facts a line down.
        className="-my-2.5 inline-flex items-center text-base font-semibold leading-6 text-foreground underline-offset-4 [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)] sm:my-0"
      >
        {shown}
      </Link>
    );
  }
  return <span className="text-base font-semibold leading-6 text-foreground [overflow-wrap:anywhere]">{shown}</span>;
}

function SalesRow({
  row,
  board,
  todayKey,
  pending,
  onCheer,
}: {
  row: TeamBoardRow;
  board: TeamBoard;
  todayKey: string;
  pending: boolean;
  onCheer: (row: TeamBoardRow, cheer: boolean, from: HTMLElement) => void;
}) {
  const facts = rowFacts(row, todayKey).filter((fact) => fact !== "First day");
  const cheers = cheerLine(row);
  const can = canCheer(board, row);
  const shownName = row.name ?? "this agent";
  return (
    <motion.li
      id={"galaxy-standing-" + row.agentKey} tabIndex={-1}
      data-place={row.rank}
      data-viewer={row.isViewer || undefined}
      layout="position"
      layoutDependency={row.rank}
      transition={{ layout: { duration: 0.36 } }}
      className={cn(
        // Rank, then the name with its facts and who cheered, then the amount. On phones the Cheer
        // button sits under the amount; from sm it sits to the amount's left.
        "standing-row grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 px-3 py-3.5 sm:items-center sm:gap-x-4 sm:px-5",
        row.isViewer && "bg-tone-gold/8 !border-l-primary",
      )}
    >
      <div className="flex items-center gap-3">
        <RankMark rank={row.rank} />
        <span className="hidden sm:flex"><Face name={row.name} url={row.avatarUrl} /></span>
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <PersonName name={row.name} agentId={row.agentId} linkable={row.readable} />
          <LiveRankMovement rank={row.rank} />
          <ProductionMilestone firstDate={row.firstPolicyDate} endExclusive={board.windowEnd} today={todayKey} />
          {row.isViewer ? <TonePill tone="gold">You</TonePill> : null}
          {row.departed ? <TonePill tone="slate">Left the team</TonePill> : null}
          {row.agency && !/^apex financial$/i.test(row.agency) ? <TonePill tone="royal">{row.agency}</TonePill> : null}
        </div>
        <FactLine facts={facts} className="mt-0.5" />
        {cheers ? (
          <p className="mt-1 flex items-start gap-1.5 text-sm leading-5 text-muted-foreground">
            <PartyPopper className="mt-0.5 h-4 w-4 shrink-0 text-tone-gold" aria-hidden="true" />
            <span>{cheers}</span>
          </p>
        ) : null}
      </div>
      <div className="flex flex-col items-end gap-2 sm:flex-row-reverse sm:items-center sm:gap-5">
        <span className="standing-amount pt-0.5 text-lg font-bold leading-6 tabular-nums text-foreground sm:min-w-[6.5rem] sm:pt-0 sm:text-right sm:text-xl"><CountUp value={row.ap} format={formatPostedAP} /> <small className="text-xs">AP</small></span>
        {can ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-pressed={row.cheeredByMe}
            aria-label={`${row.cheeredByMe ? "Cheered" : "Cheer"} ${shownName}`}
            disabled={pending}
            onClick={(event) => onCheer(row, !row.cheeredByMe, event.currentTarget)}
            className={cn(
              "h-9 shrink-0 gap-1.5 rounded-full px-3.5 text-sm font-semibold",
              row.cheeredByMe && cn(TONE_CLASS.gold.soft, TONE_CLASS.gold.text, TONE_CLASS.gold.border, "hover:bg-tone-gold/12"),
            )}
          >
            <PartyPopper className="h-4 w-4" aria-hidden="true" />
            {row.cheeredByMe ? "Cheered" : "Cheer"}
          </Button>
        ) : null}
      </div>
      <ProductionTrack premium={row.ap} leader={board.rows[0]?.ap ?? 0} />
    </motion.li>
  );
}

function SalesBoard({ window, customRange, when }: { window: BoardWindow; customRange?: { start: string; end: string } | null; when: string }) {
  const query = useTeamBoard(window, customRange);
  const setCheer = useSetCheer();
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const { todayKey } = query;
  const board = query.data ?? null;
  useOwnerReportedPendingDeals(query.range?.start, query.range?.end, !board);

  useProductionRealtime(() => {
    void query.refetch();
  }, 300);

  const onCheer = (row: TeamBoardRow, cheer: boolean, from: HTMLElement) => {
    if (!board) return;
    setPendingKey(row.agentKey);
    setCheer.mutate(
      { agentKey: row.agentKey, monthStart: board.monthStart, cheer },
      {
        onSuccess: (result) => {
          if (result.cheeredByMe) void celebrate("save", from);
        },
        onError: (error) => {
          toast.error(`Your cheer did not go through. ${errorMessage(error)}`);
        },
        onSettled: () => setPendingKey(null),
      },
    );
  };

  return (
    <QueryState {...describeQuery(query)} label="the leaderboard" className={loadingRoom(query)} onRetry={() => void query.refetch()} asOf={query.dataUpdatedAt}>
      {board ? <SalesBoardBody board={board} window={window} when={when} todayKey={todayKey} pendingKey={pendingKey} onCheer={onCheer} /> : null}
    </QueryState>
  );
}

function SalesBoardBody({
  board,
  window,
  when,
  todayKey,
  pendingKey,
  onCheer,
}: {
  board: TeamBoard;
  window: BoardWindow;
  when: string;
  todayKey: string;
  pendingKey: string | null;
  onCheer: (row: TeamBoardRow, cheer: boolean, from: HTMLElement) => void;
}) {
  const month = monthName(board.monthStart, todayKey);

  if (board.access === "none") {
    return (
      <div className="flex items-start gap-3 rounded-2xl border border-border bg-card p-4 sm:p-5">
        <ToneBubble tone="slate"><Users /></ToneBubble>
        <div className="min-w-0">
          <p className="text-base font-semibold text-foreground">The team board is for active agents</p>
          <p className="mt-1 text-[15px] leading-6 text-muted-foreground">
            {board.me
              ? `Your sales ${when}: ${formatMoney(board.me.ap)} from ${plural(board.me.deals, "deal")}. If you are on the team and think this is wrong, ask your manager to check your account.`
              : "You need an active agent account to see who is on the board. Ask your manager if you think this is wrong."}
          </p>
        </div>
      </div>
    );
  }

  const tiles: ScoreTile[] = boardTiles(board, window, todayKey).map((t) => ({
    label: t.label,
    value: t.value,
    hint: t.hint,
    tone: t.tone,
    emphasis: t.emphasis,
    icon: TILE_ICON[t.key],
    format: t.kind === "count" ? (n: number) => n.toLocaleString("en-US") : t.kind === "rank" ? formatRank : formatTileMoney,
  }));
  const empty = emptyBoardText(board, window, todayKey);
  const below = board.fullReader && board.belowBarAp !== null && board.belowBarAp > 0 ? board.belowBarAp : null;

  return (
    <div className="space-y-4">
      <TeamRecognitionTotal start={board.windowStart} end={board.windowEnd} board plain />
      <OwnerReportedPendingDeals start={board.windowStart} end={board.windowEnd} />
      <YourPositionCard rows={board.rows} />
      <Podium rows={board.rows} />
      <GrowScoreboard label={`Your standing ${when}`} tiles={tiles} />

      {board.minimum > 0 && <div className="flex items-start gap-3 rounded-xl border border-tone-gold/35 bg-card px-4 py-3">
        <ToneBubble tone="gold" size="sm"><Target /></ToneBubble>
        <p className="min-w-0 text-[15px] leading-6 text-foreground">
          <span className="font-semibold">Monthly ranking minimum · {formatMoney(board.minimum)}. </span>
          {boardRule(board, todayKey)}
        </p>
      </div>}

      {board.rows.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-border bg-card px-4 py-8 text-center">
          <p className="text-base font-semibold text-foreground">{empty.title}</p>
          <p className="mt-1 text-[15px] text-muted-foreground">{empty.body}</p>
        </div>
      ) : (
        <section aria-label={`Leaderboard ${when}`}>
          <ol key={`${window}:${board.windowStart}:${board.windowEnd}`} className="standing-list">
            {board.rows.map((row) => (
              <SalesRow key={row.agentKey} row={row} board={board} todayKey={todayKey} pending={pendingKey === row.agentKey} onCheer={onCheer} />
            ))}
          </ol>
        </section>
      )}

      {!!board.rosterWithoutSales?.length && (
        <details className="rounded-xl border border-border bg-card">
          <summary className="min-h-11 cursor-pointer px-4 py-3 text-sm font-semibold">
            Active roster · {board.rosterWithoutSales.length} without sales in these dates
          </summary>
          <ul className="grid gap-3 border-t border-border p-4 sm:grid-cols-2 lg:grid-cols-3">
            {board.rosterWithoutSales.map((r) => (
              <li key={r.agentId}><PersonName name={r.name} agentId={r.agentId} linkable={r.readable} /></li>
            ))}
          </ul>
        </details>
      )}
      {below !== null || board.agencyGap.length > 0 ? (
        <div className="space-y-1.5 px-1 text-sm leading-5 text-muted-foreground">
          {below !== null ? (
            <p>
              {window === "today" || window === "week"
                ? `Not on the board: ${formatMoney(below)} sold ${when} by agents under ${formatMoney(board.minimum)} for ${month}.`
                : `Not on the board: ${formatMoney(below)} ${when} from agents under ${formatMoney(board.minimum)}.`}
            </p>
          ) : null}
          {board.agencyGap.map((g) => (
            <p key={g.agency}>
              {g.agency}: {formatMoney(g.ap)} from {plural(g.deals, "deal")} the agency reported that is not matched to a seller yet. Not ranked.
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function ReferralPrompt() {
  return (
    <aside className="growth-board-referral flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/25 bg-card px-4 py-3">
      <div className="flex items-center gap-3">
        <UserPlus aria-hidden="true" className="h-5 w-5 shrink-0 text-primary" />
        <div>
          <p className="font-semibold text-foreground">Know someone we can help?</p>
          <p className="text-sm text-muted-foreground">Send a referral and track it through closing.</p>
        </div>
      </div>
      <Button asChild size="sm"><Link to="/dashboard/referrals/new">Submit a referral <ArrowRight aria-hidden="true" className="h-4 w-4" /></Link></Button>
    </aside>
  );
}

function AgencyGrowthBoardView({ window, when, customInstants }: { window: BoardWindow; when: string; customInstants?: { startIso: string; endIso: string } | null }) {
  const query = useAgencyGrowthBoard(window, customInstants);
  return (
    <QueryState
      {...describeQuery({ ...query, isEmpty: query.data ? query.data.length === 0 : undefined })}
      label="the agency growth board"
      className={loadingRoom(query)}
      onRetry={() => void query.refetch()}
      asOf={query.dataUpdatedAt}
      title={`No agency growth recorded ${when}`}
      body="Agency rankings appear when a team has a connected roster or recorded activity."
    >
      {query.data?.length ? (
        <section aria-label="Agency rankings" className="space-y-3">
          <BoardPodium unit="Agency recruits" entries={query.data.slice(0, 3).map(row => ({ id: row.agency_id, name: row.agency_name, rank: row.rank, value: row.recruits }))} />
          <p className="text-sm text-muted-foreground">Ranked by recruits in these dates. Hires and client referrals break ties. Downline counts show the current active team.</p>
          <RevealList as="ol" className="growth-board-rows divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
            {query.data.map((row) => (
              <li key={row.agency_id} id={"galaxy-standing-" + row.agency_id} tabIndex={-1} className="growth-board-row px-3 py-3 sm:px-5" data-place={row.rank} data-podium={row.rank <= 3 || undefined}>
                <div className="flex items-center gap-3">
                  <RankMark rank={row.rank} />
                  <div className="min-w-0 flex-1">
                    <PersonName name={row.agency_name} agentId={row.agency_id} linkable />
                    <div className="mt-1"><RankMovement rank={row.rank} priorRank={row.recruits || row.hires || row.referrals ? row.prior_rank : undefined} /></div>
                  </div>
                  <div className="text-right">
                    <span className="block text-xl font-extrabold tabular-nums text-foreground">{row.recruits.toLocaleString("en-US")}</span>
                    <span className="block text-xs text-muted-foreground">{row.recruits === 1 ? "recruit" : "recruits"}</span>
                  </div>
                </div>
                <dl className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  <div><dt>Direct downline</dt><dd>{row.direct_count.toLocaleString("en-US")}</dd></div>
                  <div><dt>Indirect downline</dt><dd>{row.indirect_count.toLocaleString("en-US")}</dd></div>
                  <div><dt>Verified hires</dt><dd>{row.hires.toLocaleString("en-US")}</dd><small>{row.direct_hires} direct · {row.hires - row.direct_hires} indirect</small></div>
                  <div><dt>Client referrals</dt><dd>{row.referrals.toLocaleString("en-US")}</dd></div>
                </dl>
              </li>
            ))}
          </RevealList>
        </section>
      ) : null}
    </QueryState>
  );
}

function RecruitingBoardView({ kind, window, when, customInstants }: { kind: RecruitingKind; window: BoardWindow; when: string; customInstants?: { startIso: string; endIso: string } | null }) {
  const query = useRecruitingBoard(kind, window, true, customInstants);
  const noun = kind === "referrals" ? "referred applicant" : "recruit";
  return (
    <QueryState
      {...describeQuery({ ...query, isEmpty: query.data ? query.data.rows.length === 0 : undefined })}
      label={kind === "referrals" ? "the recruiting referral board" : "the reps board"}
      className={loadingRoom(query)}
      onRetry={() => void query.refetch()}
      asOf={query.dataUpdatedAt}
      title={kind === "referrals" ? `No recruiting referrals applied ${when}` : `No recruits ${when}`}
      body="Recruits are people credited to each rep from applications created in these dates."
    >
      {query.data ? (
        <div className="space-y-3">
          <BoardPodium unit={kind === "referrals" ? "Referred applicants" : "Recruits"} entries={query.data.rows.slice(0, 3).map(row => ({ id: row.ownerId, name: row.name, photo: row.avatarUrl, rank: row.rank, value: row.applications }))} />
          {query.data.capped ? (
            <p role="status" className="rounded-xl border border-tone-warm/35 bg-tone-warm/8 px-4 py-3 text-[15px] text-foreground">
              This window has more applications than one read returns, so these counts may be low.
            </p>
          ) : null}
          <RevealList as="ol" className="growth-board-rows divide-y divide-border overflow-hidden rounded-2xl border border-border bg-card">
            {query.data.rows.map((row) => (
              <li key={row.ownerId} id={"galaxy-standing-" + row.ownerId} tabIndex={-1} className="growth-board-row grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 px-3 py-3 sm:gap-x-4 sm:px-5" data-place={row.rank} data-podium={row.rank <= 3 || undefined}>
                <div className="flex items-center gap-2.5">
                  <RankMark rank={row.rank} />
                  <Face name={row.name} url={row.avatarUrl} />
                </div>
                <div className="min-w-0">
                  <PersonName name={row.name} agentId={row.ownerId} linkable />
                  <FactLine facts={recruitingFacts(row, kind)} className="mt-0.5" />
                  <RankMovement rank={row.rank} priorRank={row.priorRank} />
                </div>
                <div className="text-right">
                  <span className="block text-lg font-bold leading-6 tabular-nums text-foreground sm:text-xl">{row.applications.toLocaleString("en-US")}</span>
                  <span className="block text-[13px] leading-4 text-muted-foreground">{row.applications === 1 ? noun : `${noun}s`}</span>
                </div>
              </li>
            ))}
          </RevealList>
        </div>
      ) : null}
    </QueryState>
  );
}

export default function Leaderboard() {
  const { effectiveMode } = useAuth();
  const leads = effectiveMode === "admin" || effectiveMode === "manager" || effectiveMode === "agency_owner";
  const [params, setParams] = useSearchParams();
  const windowParam = params.get("window");
  const window: BoardWindow = isBoardWindow(windowParam) ? windowParam : DEFAULT_BOARD_WINDOW;
  const boardParam = params.get("board");
  const board: BoardKind = leads && (boardParam === "recruiting" || boardParam === "referrals" || boardParam === "agency") ? boardParam : "sales";
  const salesToday = useBusinessToday();
  const otherToday = useBusinessToday(BUSINESS_TIMEZONE);
  const todayKey = board === "sales" ? salesToday : otherToday;

  // Custom range (inclusive day keys) lives in the URL, so a shared or reopened link lands on the
  // same board. The range is only read once both dates are valid; until then the board waits.
  const customStart = params.get("start");
  const customEnd = params.get("end");
  const customOk = window === "custom" && isValidCustomRange(customStart, customEnd);
  const customRange = customOk ? customBoardRange(customStart!, customEnd!) : null;
  const customInstants = customOk ? customBoardInstants(customStart!, customEnd!) : null;

  const when =
    window === "custom"
      ? customOk
        ? customRangePhrase(customStart!, customEnd!)
        : "for the dates you pick"
      : windowPhrase(window, boardMonthStart(window, todayKey), todayKey);

  const update = (key: "board", value: string, fallback: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value === fallback) next.delete(key);
        else next.set(key, value);
        return next;
      },
      { replace: true },
    );
  };

  // Switching window: Custom seeds a this-month-to-today default and keeps start/end; every named
  // window clears them so a later board link is never read against stale custom dates.
  const pickWindow = (next: BoardWindow) => {
    setParams(
      (prev) => {
        const params = new URLSearchParams(prev);
        if (next === "custom") {
          params.set("window", "custom");
          if (!params.get("start") || !params.get("end")) {
            params.set("start", `${todayKey.slice(0, 7)}-01`);
            params.set("end", todayKey);
          }
        } else {
          params.delete("start");
          params.delete("end");
          if (next === DEFAULT_BOARD_WINDOW) params.delete("window");
          else params.set("window", next);
        }
        return params;
      },
      { replace: true },
    );
  };

  const setCustomDate = (key: "start" | "end", value: string) => {
    setParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (value) next.set(key, value);
        else next.delete(key);
        return next;
      },
      { replace: true },
    );
  };

  const subtitle =
    board === "recruiting" ? `Recruits by rep ${when}.`
    : board === "agency" ? `Agency growth ${when}.`
    : board === "referrals" ? `Whose referrals applied ${when}.`
    : `Top sellers ${when}.`;

  const customError = window === "custom" && !customOk ? customRangeError(customStart, customEnd) : null;
  // On phones one compact control row (board and window selects) sits above the ranks.
  const phone = useIsMobile();
  const rangePicker = window === "custom"
    ? <CustomRangePicker start={customStart ?? ""} end={customEnd ?? ""} max={todayKey} error={customError} onChange={setCustomDate} />
    : null;

  return (
    <div className="competition-screen mx-auto w-full max-w-5xl space-y-5 pb-28">
      <PageHeader
        icon={<Trophy />}
        tone="gold"
        title={<span className="standing-heading">Leaderboard<span className="standing-chevrons" aria-hidden><ChevronRight /><ChevronRight /><ChevronRight /></span></span>}
        subtitle={subtitle}
        primaryAction={<Button asChild variant="outline"><Link to={window === "week" ? "/dashboard/awards?period=weekly" : "/dashboard/awards"}>{window === "week" ? "Weekly awards" : "Wins & Awards"}</Link></Button>}
        secondaryActions={<Button asChild variant="outline"><Link to="/dashboard/hall-of-fame">Hall of Fame</Link></Button>}
        viewControls={phone ? undefined : <WindowSwitch value={window} onChange={pickWindow} />}
      />

      {phone ? (
        <div className="space-y-3">
          <PhoneControls window={window} onWindow={pickWindow} board={board} onBoard={(value) => update("board", value, "sales")} showBoard={Boolean(leads)} />
          {rangePicker}
        </div>
      ) : rangePicker}

      {window === "custom" && !customOk ? null : leads ? (
        <Tabs value={board} onValueChange={(value) => update("board", value, "sales")} className="flex flex-col">
          {/* Phones use the Board select in the control row above; the tab strip is for wider screens. */}
          {phone ? null : <TabsList aria-label="Board" className="grid h-auto w-full grid-cols-2 sm:inline-grid sm:w-auto sm:grid-cols-4 sm:self-start">
            <TabsTrigger value="sales" className="min-h-11 gap-2"><DollarSign className="h-4 w-4" aria-hidden="true" />Sales</TabsTrigger>
            <TabsTrigger value="recruiting" className="min-h-11 gap-2"><UserPlus className="h-4 w-4" aria-hidden="true" />Reps</TabsTrigger>
            <TabsTrigger value="agency" className="min-h-11 gap-2"><Building2 className="h-4 w-4" aria-hidden="true" />Agency</TabsTrigger>
            <TabsTrigger value="referrals" className="min-h-11 gap-2"><Users className="h-4 w-4" aria-hidden="true" />Recruiting referrals</TabsTrigger>
          </TabsList>}
          <TabsContent value="sales" className="mt-0 sm:mt-5">{board === "sales" ? <SalesBoard window={window} customRange={customRange} when={when} /> : null}</TabsContent>
          <TabsContent value="recruiting" className="mt-0 sm:mt-5">{board === "recruiting" ? <RecruitingBoardView kind="recruiting" window={window} when={when} customInstants={customInstants} /> : null}</TabsContent>
          <TabsContent value="agency" className="mt-0 sm:mt-5">{board === "agency" ? <AgencyGrowthBoardView window={window} when={when} customInstants={customInstants} /> : null}</TabsContent>
          <TabsContent value="referrals" className="mt-0 sm:mt-5">{board === "referrals" ? <RecruitingBoardView kind="referrals" window={window} when={when} customInstants={customInstants} /> : null}</TabsContent>
        </Tabs>
      ) : (
        <SalesBoard window={window} customRange={customRange} when={when} />
      )}
      <ReferralPrompt />
    </div>
  );
}

/** From/To native date inputs for the Custom window. The error line explains an out-of-range pick. */
function CustomRangePicker({
  start,
  end,
  max,
  error,
  onChange,
}: {
  start: string;
  end: string;
  max: string;
  error: string | null;
  onChange: (key: "start" | "end", value: string) => void;
}) {
  const inputClass =
    "min-h-11 rounded-lg border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:shadow-[var(--apex-focus-ring)]";
  return (
    <div className="rounded-xl border border-border bg-card p-3">
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-muted-foreground">From</span>
          <input type="date" value={start} max={end || max} onChange={(e) => onChange("start", e.target.value)} className={inputClass} aria-label="Range start date" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-sm font-medium text-muted-foreground">To</span>
          <input type="date" value={end} min={start || undefined} max={max} onChange={(e) => onChange("end", e.target.value)} className={inputClass} aria-label="Range end date" />
        </label>
      </div>
      {error ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
    </div>
  );
}
