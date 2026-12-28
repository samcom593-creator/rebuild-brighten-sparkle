import { Suspense, lazy, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useSearchParams } from "react-router-dom";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { ArrowUpRight, CalendarDays, ChevronDown, CircleAlert, ClipboardList, FileSearch, LineChart as LineChartIcon, ShieldCheck, Trophy, UsersRound } from "lucide-react";
import { supabase } from "@/integrations/supabase/client";
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from "@/components/ui/accordion";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { QueryState, describeQuery } from "@/components/ui/query-state";
import { TrainingNextStep } from "@/components/dashboard/TrainingNextStep";
import { JoinYourTeam } from "@/components/dashboard/JoinYourTeam";
import { ScopedProductionScoreboard } from "@/components/dashboard/ScopedProductionScoreboard";
import { HomeConversions, SellingAgentsTile } from "@/components/dashboard/HomeConversions";
const OperationsCommandCenter = lazy(() => import("@/components/dashboard/OperationsCommandCenter").then(m => ({ default: m.OperationsCommandCenter })));
import { useProductionRealtime } from "@/hooks/useProductionRealtime";
import { useBusinessToday } from "@/hooks/useBusinessToday";
import { invalidateOperationalTruth } from "@/lib/invalidateOperationalTruth";
import type { HomeData } from "@/lib/homeDashboard";
import { isDayKey, isScoreboardPeriod, scoreboardWindow, windowLastDay, type ScoreboardPeriod } from "@/lib/scoreboardPeriod";
import { HomeDateBar } from "@/components/dashboard/HomeDateBar";
import { DailyStandardCard } from "@/components/dashboard/DailyStandardCard";
import { MyDailyStandard } from "@/components/dashboard/MyDailyStandard";
import { useOwnerDailyRoster } from "@/hooks/useOwnerDailyRoster";
import { ProductionPriorities } from "./ProductionPriorities";
import { OwnerDailyRoster } from "@/components/dashboard/OwnerDailyRoster";
import { HireFollowUpRoster } from "@/components/dashboard/HireFollowUpRoster";
import { OwnerProductionWorklist, ProducerFollowUp } from "@/components/dashboard/OwnerProductionWorklist";
import { useOwnerProductionWorklist } from "@/hooks/useOwnerProductionWorklist";
import { ApplicantQuestionsCard } from "@/components/dashboard/ApplicantQuestionsCard";
import { LeadTrainingCheckIn, LeadTrainingOwnerLink } from "@/components/leads/LeadTrainingCheckIn";

const HomeOperationsSummary = lazy(() =>
  import("@/components/dashboard/HomeOperationsSummary").then((m) => ({ default: m.HomeOperationsSummary })),
);
const RecordsAndBounties = lazy(() =>
  import("@/components/dashboard/RecordsAndBounties").then((m) => ({ default: m.RecordsAndBounties })),
);
const MondayRollCall = lazy(() =>
  import("@/components/dashboard/MondayRollCall").then((m) => ({ default: m.MondayRollCall })),
);
const CarrierCoverage = lazy(() =>
  import("@/components/dashboard/CarrierCoverage").then((m) => ({ default: m.CarrierCoverage })),
);
const EthosContractCheck = lazy(() =>
  import("@/components/dashboard/EthosContractCheck").then((m) => ({ default: m.EthosContractCheck })),
);
const TeamAttendance = lazy(() =>
  import("@/components/team/TeamAttendance").then((m) => ({ default: m.TeamAttendance })),
);
const NeedsAttention = lazy(() =>
  import("@/components/dashboard/NeedsAttention").then((m) => ({ default: m.NeedsAttention })),
);

// F24: the only Recharts consumer on the Home route. Lazy, and rendered only
// after the "Trend and policy status" disclosure has been opened once, so a
// cold visit neither requests the vendor-charts chunk nor mounts the chart.
const OwnerMoneyLeaders = lazy(() => import("@/components/finances/OwnerMoneyLeaders"));
const ANALYTICS_OPEN_KEY = "galaxy:home:analytics-open";
const HomeAnalyticsPanel = lazy(() =>
  import("@/components/dashboard/HomeAnalyticsPanel").then((m) => ({ default: m.HomeAnalyticsPanel })),
);

// APEX native operating dashboard. Historical references informed the visual
// hierarchy only; live workflows never depend on AgentLink or InsuraCloud.
//
// Every number comes from a server-side RPC, never from client arrays: the
// conversion strip and Selling agents from home_conversion_people (OVERHAUL-home,
// 2026-10-29), the trend and policy status under Reports from
// apex_admin_home_dashboard, production from the scoreboard's own RPC. The page
// this replaced fired ~20 client-side queries — measured on a live load as 33
// API calls including agentlink_deals_snapshot EIGHT times and agents SEVEN
// times — several against the legacy `deals` table, and derived headline counts
// from arrays PostgREST silently caps at 1000 rows. That is both why the
// dashboard felt laggy and why it disagreed with the leaderboard.
//
// F22: the window the RPC is asked for is built from the Phoenix business-day
// KEY (useBusinessToday) with the key-space helpers in src/lib/homeDashboard.
// The builder this replaces took local midnight of the 1st in the browser's
// zone and formatted it in Phoenix, which put the October start on 2026-09-30
// for every viewer east of Arizona and read "today" as yesterday under UTC.
// Nothing in this file constructs a Date or formats one.

export function AgentCloudHome() {
  const { isAdmin, user } = useAuth();
  const queryClient = useQueryClient();
  // The Phoenix business day, kept live across midnight and tab wake-ups.
  const todayKey = useBusinessToday();
  // ONE date bar for every production number on Home (Galaxy map, Home gate). The
  // scoreboard renders the controls; Home owns the state, so the dashboard RPC and
  // Total IMO by agency read the exact window the scoreboard shows. Two pickers gave
  // two answers for the same month: "This month" ran to Nov 1 and counted policies
  // dated later in October, while the scoreboard read month to date.
  //
  // MP-302: the range lives in the address (?period=&through=&from=), not in component
  // state, so opening a person from a card and coming back, a reload, or a shared link all
  // land on the same dates. A missing or malformed value falls back to this month to date.
  const [params, setParams] = useSearchParams();
  const rawPeriod = params.get("period");
  const period: ScoreboardPeriod = isScoreboardPeriod(rawPeriod) ? rawPeriod : "month";
  const rawThrough = params.get("through");
  // The window follows the business day until someone picks another date: a picked date
  // sticks, "today" rolls over at Phoenix midnight and after a laptop wake.
  const pickedDate = isDayKey(rawThrough) && rawThrough < todayKey ? rawThrough : null;
  const throughDate = pickedDate ?? todayKey;
  const rawFrom = params.get("from");
  const customStart = isDayKey(rawFrom) && rawFrom <= throughDate ? rawFrom : throughDate;
  const writeRange = (next: { period?: ScoreboardPeriod; through?: string | null; from?: string | null }) => {
    setParams((prev) => {
      const out = new URLSearchParams(prev);
      const set = (key: string, value: string | null | undefined) => { if (value) out.set(key, value); else out.delete(key); };
      if (next.period !== undefined) set("period", next.period === "month" ? null : next.period);
      if (next.through !== undefined) set("through", next.through && next.through !== todayKey ? next.through : null);
      if (next.from !== undefined) set("from", next.from);
      return out;
    }, { replace: true });
  };
  // A preset is anchored to today; only Custom and the scoreboard's own picker move the end.
  const setPeriod = (p: ScoreboardPeriod) =>
    writeRange(p === "custom" ? { period: p, from: customStart, through: throughDate } : { period: p, from: null, through: isAdmin ? null : undefined });
  const setThroughDate = (d: string) => writeRange({ through: d });
  const win = scoreboardWindow(period, throughDate, customStart);
  // The conversion strip counts inclusive days; the scoreboard window's end is exclusive.
  const range = { start: win.start, end: windowLastDay(win) };
  const [view, setView] = useState("overview");
  const dailyRoster = useOwnerDailyRoster(todayKey, isAdmin && view === "overview" ? user?.id : undefined);
  // Give the daily roster the first read. The longer worklist can run after either outcome.
  const worklist = useOwnerProductionWorklist(range.start, range.end, user?.id, isAdmin && view === "overview" && dailyRoster.isFetched);
  // F24: the analytics panel mounts on the first expansion and stays mounted
  // afterwards, so re-opening does not refetch the chunk or lose chart state.
  // Sam 2026-12-08 ("reintroduce the whole graph"): once someone opens the production graph it stays open on
  // their later visits. It still never loads for anyone who has not opened it (the RPC below costs ~2.2s).
  const [analyticsStartsOpen] = useState(() => {
    try { return window.localStorage.getItem(ANALYTICS_OPEN_KEY) === "1"; } catch { return false; } // empty-catch-allow:localstorage-incognito
  });
  const [analyticsOpened, setAnalyticsOpened] = useState(analyticsStartsOpen);
  const home = useQuery({
    queryKey: ["apex-home-dashboard", win.start, win.end, user?.id],
    // OVERHAUL-home (2026-10-29): the trend chart and policy status under Reports are the
    // only things left on Home that read this RPC (the vanity roster tiles that also read
    // it are gone), so it waits until that panel is opened instead of costing every visit
    // ~2.2s of database time for numbers nobody is looking at.
    enabled: analyticsOpened,
    staleTime: 120_000,
    // No poll. MEASURED: apex_admin_home_dashboard is the platform's second
    // most expensive call — 10,755 calls averaging 2,205ms, 6.6 hours of
    // database time. It refreshes from the realtime channel below instead,
    // which is both cheaper and fresher than waiting up to 5 minutes.
    refetchOnWindowFocus: false,
    // MP-431: a timed-out call has already burned its 8s of database time; one
    // retry after the 15s single-flight window has had time to fill, not two
    // back-to-back.
    retry: 1,
    retryDelay: 4_000,
    queryFn: async (): Promise<HomeData> => {
      const { data, error } = await supabase.rpc("apex_admin_home_dashboard" as never, {
        p_start: win.start,
        p_end: win.end,
      } as never);
      if (error) throw error;
      return data as unknown as HomeData;
    },
  });
  const { data, refetch } = home;

  // Realtime instead of the 5-minute poll it replaced.
  // MP-431: cancelRefetch defaults to true, which aborted the in-flight call on
  // every realtime flush and started another while the database kept executing
  // the abandoned one. Let the in-flight call finish and dedupe onto it.
  useProductionRealtime(() => { if (analyticsOpened) void refetch({ cancelRefetch: false }); }, 800);

  // MP-436: broadcast:false is LOAD-BEARING. This callback runs FROM the
  // "production-realtime-update" event; re-emitting it here closed a ring that
  // re-drove itself every 350ms on zero row changes, calling the platform's
  // three most expensive RPCs at ~45/min for as long as this page was open.
  useProductionRealtime(
    () => invalidateOperationalTruth(queryClient, { broadcast: false }),
    350,
  );

  // F23: no early return. The page frame and the period controls are always in
  // the tree; only the blocks that depend on the RPC change state, and a
  // failed refresh keeps the last loaded numbers on screen under an as-of label.
  const homeState = describeQuery(home);
  const productionBoard = useRef<HTMLDivElement>(null);
  const hireQueue = useRef<HTMLDivElement>(null);
  const dashboardViews = useRef<HTMLDivElement>(null);

  function openDashboardSection(nextView: "overview" | "operations") {
    flushSync(() => setView(nextView));
    const target = nextView === "overview" ? hireQueue.current : dashboardViews.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "start", behavior: "instant" });
  }

  return (
    <div className="space-y-5">
      {!isAdmin && (
        <>
          <LeadTrainingCheckIn />
          <JoinYourTeam />
          <TrainingNextStep />
          <Link to="/dashboard/referrals/new" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
            Send a client referral <ArrowUpRight className="size-4" aria-hidden />
          </Link>
        </>
      )}
      {isAdmin && <header className="galaxy-production-hero space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-2">
          <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Production dashboard</h1>
          <nav aria-label="Production actions" className="flex flex-wrap items-center gap-x-5">
            <Link to="/dashboard/leaderboard" className="inline-flex min-h-11 items-center gap-2 rounded-md bg-primary px-3 text-sm font-semibold text-primary-foreground hover:bg-primary/90">
              <Trophy className="size-4" aria-hidden /> Top Producers
            </Link>
            <button type="button" onClick={() => openDashboardSection("overview")} className="min-h-11 text-left text-sm font-semibold hover:underline">
              Review new hires
            </button>
            <Link to="/dashboard/onboarding-master" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-primary hover:underline">
              Master onboarding <ArrowUpRight className="h-4 w-4" aria-hidden />
            </Link>
            <LeadTrainingOwnerLink />
            <button type="button" onClick={() => openDashboardSection("operations")} className="min-h-11 text-left text-sm font-semibold text-foreground hover:underline">
              Meeting attendance and leads
            </button>
          </nav>
        </div>
      </header>}
      <Tabs ref={dashboardViews} tabIndex={-1} value={view} onValueChange={setView} className="space-y-4 scroll-mt-20">
        <TabsList className="galaxy-home-tabs" aria-label="Dashboard views">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="operations">Operations</TabsTrigger>
          <TabsTrigger value="reports">Reports</TabsTrigger>
        </TabsList>
        <TabsContent value="overview" className="space-y-4">
          {isAdmin && <div className="grid items-start gap-3 2xl:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
          <DailyStandardCard compact today={todayKey}
            verifiedProducers={dailyRoster.data?.producersAtGoal} verifiedHires={dailyRoster.data?.licensedHiresToday}
            onDetails={dailyRoster.data ? (metric) => {
              const heading = document.getElementById(`daily-roster-${metric}`);
              heading?.focus({ preventScroll: true });
              heading?.scrollIntoView?.({ block: "start" });
            } : undefined}
            onProduction={() => {
              setPeriod("day");
              productionBoard.current?.focus({ preventScroll: true });
              productionBoard.current?.scrollIntoView?.({ block: "start", behavior: "instant" });
            }}
          />
          <OwnerDailyRoster query={dailyRoster} />
        </div>}
          {isAdmin && (
            <div ref={hireQueue} tabIndex={-1} aria-label="New hire reporting" role="region" className="space-y-5 scroll-mt-20">
              <HomeDateBar
                period={period}
                label={win.label}
                todayKey={todayKey}
                throughDate={throughDate}
                customStart={customStart}
                onPeriodChange={setPeriod}
                onCustomChange={(start, through) => writeRange({ period: "custom", from: start, through })}
              />
              {view === "overview" && user?.id && worklist.data && !worklist.isError && worklist.data.today === todayKey &&
                <ProductionPriorities key={[user.id, range.start, range.end, todayKey].join("/")} data={worklist.data} />}
              <OwnerProductionWorklist viewer={user?.id} query={worklist} label={win.label}
                  fallback={<HireFollowUpRoster withContacts start={range.start} end={range.end} viewer={user?.id} />} />
            </div>
          )}
          {isAdmin && <MyDailyStandard />}
          {isAdmin && <ProducerFollowUp viewer={user?.id} data={worklist.data} />}
          {isAdmin && view === "overview" && <ApplicantQuestionsCard />}
          {isAdmin && <HomeConversions range={range} rangeLabel={win.label} />}
          <div ref={productionBoard} tabIndex={isAdmin ? -1 : undefined} role="region" aria-label="Production scoreboard" className="scroll-mt-20">
            <ScopedProductionScoreboard control={{ period, throughDate, customStart, homeRecognition: true, hideControls: isAdmin, onPeriodChange: setPeriod, onThroughDateChange: setThroughDate }} />
          </div>

          {isAdmin && <Suspense fallback={null}><OwnerMoneyLeaders compact /></Suspense>}
          {isAdmin && <SellingAgentsTile range={range} />}

        </TabsContent>
        <TabsContent value="operations" className="space-y-4">
          {isAdmin && <>
            <nav aria-label="Operations shortcuts" className="galaxy-operations-links flex flex-wrap gap-2">
              <Link to="/dashboard/calendar">Hire onboarding calendar <ArrowUpRight /></Link>
              <Link to="/dashboard/lead-manager?view=work">Lead follow-up <ArrowUpRight /></Link>
              <Link to="/dashboard/referrals/new">Send a client referral <ArrowUpRight /></Link>
              <Link to="/dashboard/my-leads">Work my leads <ArrowUpRight /></Link>
            </nav>
            <Accordion type="single" collapsible className="galaxy-operations-panels">
              {[
                { key: "attendance", label: "Meeting attendance", Icon: CalendarDays, content: <TeamAttendance defaultKind="agency_meeting" /> },
                { key: "roll-call", label: "Monday roll call", Icon: UsersRound, content: <MondayRollCall /> },
                { key: "ethos-contracts", label: "Ethos contracts", Icon: ShieldCheck, content: <EthosContractCheck /> },
                { key: "carrier-records", label: "Carrier records", Icon: FileSearch, content: <CarrierCoverage /> },
                { key: "follow-up", label: "Needs attention", Icon: CircleAlert, content: <NeedsAttention /> },
                { key: "worklists", label: "Recruiting and contracting", Icon: ClipboardList, content: <><OperationsCommandCenter /><HomeOperationsSummary /></> },
              ].map(({ key, label, Icon, content }) => (
                <AccordionItem key={key} value={key} data-panel={key}>
                  <AccordionTrigger className="gap-3 px-4 text-left">
                    <span className="flex items-center gap-3"><span className="galaxy-operation-icon"><Icon className="size-5" aria-hidden /></span>{label}</span>
                  </AccordionTrigger>
                  <AccordionContent className="space-y-3 px-4">
                    <Suspense fallback={<QueryState status="loading" label={label} />}>{content}</Suspense>
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          </>}
          {!isAdmin && <Suspense fallback={<QueryState status="loading" label="operations" />}><HomeOperationsSummary /></Suspense>}
        </TabsContent>
        <TabsContent value="reports" className="space-y-4">
          <HomeDateBar period={period} label={win.label} todayKey={todayKey} throughDate={throughDate} customStart={customStart}
            onPeriodChange={setPeriod} onCustomChange={(start, through) => writeRange({ period: "custom", from: start, through })} />
          <Suspense fallback={<QueryState status="loading" label="records" />}>
            <RecordsAndBounties />
          </Suspense>

      {/* MP-338 declutter. Sam: "so much options, that looks kinda cluttery."
          The home stacked ten full-width sections; the bottom two are the
          analytical ones an agent reads occasionally, not daily. Collapsed by
          default behind a disclosure rather than DELETED — the rule on this
          codebase is that a surface is never removed to tidy a page, because
          the numbers on it are the only place some of them exist. Native
          <details> so it needs no library and stays keyboard- and
          screen-reader-operable. F24: a closed <details> only hides its
          children, so the panel is rendered only once the disclosure has been
          opened (onToggle), and its module is imported lazily at that moment. */}
      <details
        className="group [&[open]_.chev]:rotate-180"
        open={analyticsStartsOpen}
        onToggle={(event) => {
          const open = event.currentTarget.open;
          if (open) setAnalyticsOpened(true);
          try { window.localStorage.setItem(ANALYTICS_OPEN_KEY, open ? "1" : "0"); } catch { /* private mode */ } // empty-catch-allow:localstorage-incognito
        }}
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-xl border border-primary/40 bg-primary/10 px-4 py-3 text-[13px] font-extrabold uppercase tracking-[0.15em] text-primary hover:bg-primary/15">
          <LineChartIcon className="h-4 w-4" />
          Trend and policy status
          <ChevronDown className="chev ml-auto h-4 w-4 transition-transform" />
        </summary>
        <div className="mt-3">
          {analyticsOpened ? (
            <Suspense fallback={<QueryState status="loading" label="trend and policy status" />}>
              <QueryState
                {...homeState}
                compact
                label="trend and policy status"
                onRetry={() => void refetch()}
                asOf={home.dataUpdatedAt}
                title="No trend or policy status for this window"
                body="The secured source returned nothing to show."
              >
                {data ? <HomeAnalyticsPanel trend={data.trend} lifetime={data.lifetime} policyStatus={data.policy_status} todayKey={todayKey} /> : null}
              </QueryState>
            </Suspense>
          ) : null}
        </div>
      </details>
        </TabsContent>
      </Tabs>
      {isAdmin && view === "overview" && <JoinYourTeam />}
    </div>
  );
}
