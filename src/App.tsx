import { Suspense, lazy, useEffect, useState } from "react";
import { PageSkeleton } from "@/components/ui/page-skeleton";
// wave-17 (2026-06-04): Toaster + Sonner moved off the eager entry static
// graph. Together they pulled @radix-ui/react-toast (vendor-radix slice)
// + sonner + next-themes (vendor-ui slice) into landing's critical path
// even though `/` never fires a toast — only post-navigation routes do.
// Lazy-loading + idle-prefetch keeps user-fired toasts working without
// the cold-landing CSS/JS cost.
// GROW-CRAFT-4 (2026-10-28): the shadcn/Radix toaster is retired. Sonner is the
// only toaster; every former useToast() caller now imports { toast } from "sonner".
const SonnerToaster = lazy(() =>
  import("@/components/ui/sonner").then((m) => ({ default: m.Toaster })),
);
// wave-18 (2026-06-04): TooltipProvider moved into AuthenticatedShell. Zero
// landing-eager components mount a <Tooltip>. All Tooltip consumers live under
// dashboard routes (already wrapped in AuthenticatedShell) — App-level provider
// was the sole static-import edge dragging vendor-radix's tooltip slice + popper
// transitive graph onto every cold landing visit.
// wave-23 (2026-06-06): QueryClientProvider + queryClient eager imports retired.
// They were the sole module-graph edges anchoring vendor-query (28 KB raw / 7.95 KB gz)
// to the cold-landing modulepreload chain — zero eager-landing components reference
// react-query directly. The shared lazy wrapper `LazyQueryRoot` mounts QCP via a
// React.lazy chunk, used by (1) HeroSection's LiveStats+RecentHires Suspense block,
// (2) Index's lower lazy Suspense block, and (3) the App-level `QueryShell` layout
// route that wraps every non-landing path. The shared singleton queryClient still
// lives in `@/shared/api/queryClient` so every QCP mount points at the same cache.
import { BrowserRouter, Routes, Route, Navigate, Outlet, useLocation, useParams } from "react-router-dom";
// a11y (2026-09-15): framer-motion drives its animations through JS/WAAPI, which the
// prefers-reduced-motion CSS override in index.css cannot reach. MotionConfig
// reducedMotion="user" makes all 117 motion surfaces honour the OS setting.
import { MotionConfig } from "framer-motion";
import { LazyQueryRoot } from "@/shared/api/LazyQueryRoot";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { AuroraBackground } from "@/components/layout/AuroraBackground";
import { ScrollToTop } from "@/components/ui/scroll-to-top";
import { SidebarProvider } from "@/hooks/useSidebarState";
import { AuthProvider, useAuth } from "@/hooks/useAuth";
// wave-33 (2026-07-12) P0 HOTFIX: ConfirmProvider hoisted to the app root so
// EVERY route inherits it. Previously it lived only inside AuthenticatedShell,
// but the global <AgentProfileDrawer /> mounts in QueryShell (covers /login,
// /apply, etc.) and calls useConfirm() — with no provider above QueryShell it
// threw "useConfirm must be used inside <ConfirmProvider>", tripping the
// ErrorBoundary and white-screening /login and every non-landing public route.
import { ConfirmProvider } from "@/hooks/useConfirm";
import { useAgentProfileDrawer } from "@/stores/agentProfileDrawer";
// AuthenticatedShell is lazy: it pulls in SidebarLayout + CommandPalette +
// CelebrationProvider + RequireProfilePicture which the literal landing route
// (`/`) does NOT need. Eager-importing it shipped ~40-60kB of sidebar/command
// UI on every cold visitor. Lazy means landing only loads the shell once a
// dashboard route is navigated to.
const loadAuthenticatedShell = () =>
  import("@/components/layout/AuthenticatedShell").then((m) => ({ default: m.AuthenticatedShell }));
const AuthenticatedShell = lazy(loadAuthenticatedShell);
import { RouteTelemetry } from "@/shared/telemetry/useRouteTelemetry";
import { RouteCanonical } from "@/components/seo/RouteCanonical";
// SupabaseHealthBanner is lazy: it renders null 99% of the time (only shows when
// Postgres data plane is slow/down). Eager-loading it pulled @/integrations/supabase/client
// + its 60s probe into the entry chunk. Deferring until 1s after LCP is invisible to
// users — outages are not first-paint events.
const SupabaseHealthBanner = lazy(() =>
  import("@/components/SupabaseHealthBanner").then((m) => ({
    default: m.SupabaseHealthBanner,
  })),
);
import { initTelemetry } from "@/shared/telemetry/track";

import { ProtectedRoute } from "@/components/ProtectedRoute";
// MP-311: the Galaxy Dialer line, held above every page once an agent starts it (stay on the call anywhere on the site).
const GalaxyDialerEngineHost = lazy(() => import("@/components/dialer/GalaxyDialerEngineHost"));
// MP-311: a teammate on a live call can ask you in; the ask covers whatever page you are on.
const GalaxyMergeAskListener = lazy(() => import("@/components/dialer/GalaxyMergeAskListener"));
const SamOnlyRoute = lazy(() => import("@/components/SamOnlyRoute").then((module) => ({ default: module.SamOnlyRoute })));
import { DemoModeBanner } from "@/components/DemoModeBanner";
import { RecruitingShortLink } from "@/components/RecruitingShortLink";
import { useDialerEngine } from "@/lib/galaxyDialerEngine";
import { legacyRedirectTarget } from "@/lib/legacyRedirect";

initTelemetry();

// One hop, never two: every retired URL below points straight at the page that
// now owns the work, and the visitor's ?query and #hash ride along so a
// bookmarked filter, record or anchor survives the move. Measured at HEAD on
// 2026-10-15 before this change: 16 aliases were chains of two or three
// redirects (team-hierarchy -> agents -> crm -> team) and 32 were plain
// <Navigate> elements that dropped the query string.
// src/tests/lib/appRoutingContract.test.ts keeps both from coming back.
function LegacyWorkspaceRedirect({ to }: { to: string }) {
  const location = useLocation();
  const params = useParams();
  return <Navigate to={legacyRedirectTarget(to, location, params)} replace state={{ migratedFrom: location.pathname }} />;
}

// Eagerly loaded pages (critical path) — only the literal landing.
// Login + Apply moved to lazy so a visitor who only sees the home page
// doesn't pay for their (~50-100 kB each) bundles up front.
import Index from "./pages/Index";
const NotFound = lazy(() => import("./pages/NotFound"));
const Login = lazy(() => import("./pages/Login"));
// WIB 2026-10-06: lazy() fetches on first RENDER, and /apply renders inside
// QueryShell's lazy QueryProviderInner, so a cold /apply visit was a 3-level
// waterfall: entry -> QueryProviderInner + vendor-supabase -> Apply chunk
// (prod trace: Apply requested at 570ms, only after supabase landed at 560ms).
// Landing directly on /apply starts the chunk at module eval instead, in
// parallel with the provider. Same specifier, so the module map dedupes it.
const loadApply = () => import("./pages/Apply");
if (typeof window !== "undefined" && /^\/apply\/?$/.test(window.location.pathname)) {
  // empty-catch-allow:apply-prefetch — a failed prefetch is retried by lazy() on render, where chunkRecovery owns the error.
  loadApply().catch(() => {});
}
const Apply = lazy(loadApply);
const AssistantInterviewForm = lazy(() => import("./pages/AssistantInterviewForm"));
const StateCareerLanding = lazy(() => import("./pages/StateCareerLanding"));
const CareersIndex = lazy(() => import("./pages/CareersIndex"));

// Lazy loaded pages (heavy or less critical)
const LogNumbers = lazy(() => import("./pages/LogNumbers"));
const ApplySuccess = lazy(() => import("./pages/ApplySuccess"));
const ApplySuccessLicensed = lazy(() => import("./pages/ApplySuccessLicensed"));
const ApplySuccessUnlicensed = lazy(() => import("./pages/ApplySuccessUnlicensed"));
const UnlicensedOverview = lazy(() => import("./pages/UnlicensedOverview"));
const ApplicationStatus = lazy(() => import("./pages/ApplicationStatus"));
const StaleRecovery = lazy(() => import("./pages/StaleRecovery"));
const GetLicensed = lazy(() => import("./pages/GetLicensed"));
const Vsl = lazy(() => import("./pages/Vsl"));
const ResourcesLicensing = lazy(() => import("./pages/ResourcesLicensing"));
const TrainingIndex = lazy(() => import("./pages/TrainingIndex"));
const Signup = lazy(() => import("./pages/Signup"));
const AgentSignup = lazy(() => import("./pages/AgentSignup"));
const ClaimAccount = lazy(() => import("./pages/ClaimAccount"));
const Unsubscribe = lazy(() => import("./pages/Unsubscribe"));
const AgentNumbersLogin = lazy(() => import("./pages/AgentNumbersLogin"));
const loadDashboard = () => import("./pages/Dashboard");
const Dashboard = lazy(loadDashboard);
const VaManagerPortal = lazy(() => import("./pages/VaManagerPortal"));
const ApexControl = lazy(() => import("./pages/ApexControl"));
const OwnerPriority = lazy(() => import("./pages/OwnerPriority"));
const MoneyInbox = lazy(() => import("./pages/MoneyInbox"));
const LaunchBoard = lazy(() => import("./pages/LaunchBoard"));
const Agencies = lazy(() => import("./pages/Agencies"));
const SharePage = lazy(() => import("./pages/SharePage"));
const BuildersDashboard = lazy(() => import("./pages/BuildersDashboard"));
const DashboardApplicants = lazy(() => import("./pages/DashboardRecruiting"));
const DashboardAccounts = lazy(() => import("./pages/DashboardAccounts"));
const Storefront = lazy(() => import("./pages/Storefront"));
const AgencyPartners = lazy(() => import("./pages/AgencyPartners"));
const XcelPipeline = lazy(() => import("./pages/XcelPipeline"));
const DashboardCRM = lazy(() => import("./pages/DashboardCRM"));
const RecruitingLinks = lazy(() => import("./pages/RecruitingLinks"));
const ContentAccessGate = lazy(() => import("./components/content/ContentAccessGate").then((m) => ({ default: m.ContentAccessGate })));
const CallLab = lazy(() => import("./pages/CallLab"));
const CallRecordings = lazy(() => import("./pages/CallRecordings"));
const CallLabLive = lazy(() => import("./pages/CallLabLive"));
const CallLabReport = lazy(() => import("./pages/CallLabReport"));
const DashboardAgedLeads = lazy(() => import("./pages/DashboardAgedLeads"));
const DashboardCommandCenter = lazy(() => import("./pages/DashboardCommandCenter"));
const ManagerNextStepBoard = lazy(() => import("./pages/ManagerNextStepBoard"));
const RecruitPipeline = lazy(() => import("./pages/RecruitPipeline"));
const AdminStuckPool = lazy(() => import("./pages/AdminStuckPool"));
const AdminFunnelHealth = lazy(() => import("./pages/AdminFunnelHealth"));
const AdminEmailGaps = lazy(() => import("./pages/AdminEmailGaps"));
const AdminPolicyLeads = lazy(() => import("./pages/AdminPolicyLeads"));
const AdminMissingAlLink = lazy(() => import("./pages/AdminMissingAlLink"));
const DashboardToday = lazy(() => import("./pages/DashboardToday"));
const OnboardingLadder = lazy(() => import("./pages/OnboardingLadder"));
const AdminProducerTrends = lazy(() => import("./pages/AdminProducerTrends"));
const LicensedInbox = lazy(() => import("./pages/LicensedInbox"));
// MP-TEAM-RECOVERY: the Ethos call sheet and the inactive-agent recovery queue now render inside one
// page with a shared state filter; the two old routes redirect there with ?tab=.
const OwnerOnboarding = lazy(() => import("./pages/OwnerOnboarding"));
const TeamRecovery = lazy(() => import("./pages/TeamRecovery"));
const CarrierCommand = lazy(() => import("./pages/CarrierCommand"));
const ApexTrainingEntry = lazy(() => import("./pages/ApexTrainingEntry"));
const ClientService = lazy(() => import("./pages/ClientService"));
const ClientServiceWorklist = lazy(() => import("./pages/ClientServiceWorklist"));
const ClientDetail = lazy(() => import("./pages/ClientDetail"));
const GalaxyBooking = lazy(() => import("./pages/GalaxyBooking"));
const Welcome = lazy(() => import("./pages/Welcome"));
const ScheduleCall = lazy(() => import("./pages/ScheduleCall"));
const Settings = lazy(() => import("./pages/Settings"));
const DeletedLeadsVault = lazy(() => import("./pages/DeletedLeadsVault"));

const PendingApproval = lazy(() => import("./pages/PendingApproval"));
const AgentCommandDashboard = lazy(() => import("./pages/AgentCommandDashboard"));
const CourseCatalog = lazy(() => import("./pages/CourseCatalog"));
const TrainingHub = lazy(() => import("./pages/TrainingHub"));
const TrainingHubCourse = lazy(() => import("./pages/TrainingHubCourse"));
const MagicLogin = lazy(() => import("./pages/MagicLogin"));
const Numbers = lazy(() => import("./pages/Numbers"));
const Privacy = lazy(() => import("./pages/Privacy"));
const Terms = lazy(() => import("./pages/Terms"));
const Disclosures = lazy(() => import("./pages/Disclosures"));
const Install = lazy(() => import("./pages/Install"));
const CourseProgress = lazy(() => import("./pages/CourseProgress"));
const CourseContent = lazy(() => import("./pages/CourseContent"));
const PurchaseLeads = lazy(() => import("./pages/PurchaseLeads"));
const LeadsLanding = lazy(() => import("./pages/LeadsLanding"));
const CallCenter = lazy(() => import("./pages/CallCenter"));
const GalaxyDialer = lazy(() => import("./pages/GalaxyDialer"));
const GalaxyDialerAnalytics = lazy(() => import("./pages/GalaxyDialerAnalytics"));
// v9 Wave A complaint #2: LeadCenter no longer mounted; /dashboard/leads redirects.
// const LeadCenter = lazy(() => import("./pages/LeadCenter"));
const RecruiterDashboard = lazy(() => import("./pages/RecruiterDashboard"));
const AgentPipeline = lazy(() => import("./pages/AgentPipeline"));
const CalendarPage = lazy(() => import("./pages/CalendarPage"));
const MyDay = lazy(() => import("./pages/MyDay"));
const NotificationHub = lazy(() => import("./pages/NotificationHub"));
const LinksPage = lazy(() => import("./pages/LinksPage"));
const AdminCalendar = lazy(() => import("./pages/AdminCalendar"));
const Interviews = lazy(() => import("./pages/Interviews"));
const RecruitingPipeline = lazy(() => import("./pages/RecruitingPipeline"));
const RecruitCallNow = lazy(() => import("./pages/RecruitCallNow"));
const InterviewRecovery = lazy(() => import("./pages/InterviewRecovery"));
const ProducerReactivation = lazy(() => import("./pages/ProducerReactivation"));
const AdminBoardAccess = lazy(() => import("./pages/AdminBoardAccess"));
const AwardGraphics = lazy(() => import("./pages/AwardGraphics"));
const DailyAwards = lazy(() => import("./pages/DailyAwards"));
const ApplicantCheckin = lazy(() => import("./pages/ApplicantCheckin"));
const AgentFlow = lazy(() => import("./pages/AgentFlow"));
const InboxPage = lazy(() => import("./pages/InboxPage"));
const MyApplicants = lazy(() => import("./pages/admin/MyApplicants"));
const AddReferral = lazy(() => import("./pages/admin/AddReferral"));
const AutomationHub = lazy(() => import("./pages/AutomationHub"));
const AutomationHealth = lazy(() => import("./pages/AutomationHealth"));
// 2026-06-18 cruft strip: TeamHierarchy was retired in favor of Hierarchy
// (see line ~563 comment). The lazy import was orphaned. Removed.
const AgentPipelineSimple = lazy(() => import("./pages/AgentPipelineSimple"));
const InstagramAutomation = lazy(() => import("./pages/InstagramAutomation"));
const HiringPipeline = lazy(() => import("./pages/HiringPipeline"));
const BookOfBusiness = lazy(() => import("./pages/BookOfBusiness"));
const BusinessAnalytics = lazy(() => import("./pages/BusinessAnalytics"));
const Announcements = lazy(() => import("./pages/Announcements"));
const Finances = lazy(() => import("./pages/Finances"));
const Scripts = lazy(() => import("./pages/Scripts"));
const ProducerProfile = lazy(() => import("./pages/ProducerProfile"));
const HelpCenter = lazy(() => import("./pages/HelpCenter"));
const Resources = lazy(() => import("./pages/Resources"));
const TransferRequests = lazy(() => import("./pages/TransferRequests"));
const AgentHandbook = lazy(() => import("./pages/AgentHandbook"));
const AnnuityTraining = lazy(() => import("./pages/AnnuityTraining"));
const ClientMarketing = lazy(() => import("./pages/ClientMarketing"));
const CallingCards = lazy(() => import("./pages/CallingCards"));
const MyLandingPage = lazy(() => import("./pages/MyLandingPage"));
const PublicAgentLanding = lazy(() => import("./pages/PublicAgentLanding"));
const NeedsAnalysis = lazy(() => import("./pages/NeedsAnalysis"));
const Quoter = lazy(() => import("./pages/Quoter"));
const HallOfFame = lazy(() => import("./pages/HallOfFame"));
const DataDeletion = lazy(() => import("./pages/DataDeletion"));
const Contact = lazy(() => import("./pages/Contact"));
const BotToken = lazy(() => import("./pages/BotToken"));
const InstagramInbox = lazy(() => import("./pages/InstagramInbox"));
const TeamChat = lazy(() => import("./pages/TeamChat"));
const BulkDeals = lazy(() => import("./pages/BulkDeals"));
const AgentLinkSync = lazy(() => import("./pages/AgentLinkSync"));
const AgentLinkVault = lazy(() => import("./pages/AgentLinkVault"));
const ClientPipeline = lazy(() => import("./pages/ClientPipeline"));
const SocialDashboard = lazy(() => import("./pages/SocialDashboard"));
const CallsTodayCockpit = lazy(() => import("./pages/CallsTodayCockpit"));
// 2026-06-18 cruft strip: ManagerCommandView's lazy() entry in this file was
// duplicate — Dashboard.tsx already lazy-imports it for the manager-role view
// path (see src/pages/Dashboard.tsx:31). Removing the App.tsx duplicate avoids
// two parallel chunks for the same module without losing the role-routed render.
const WhaleRecruiting = lazy(() => import("./pages/WhaleRecruiting"));
const CarrierContracts = lazy(() => import("./pages/CarrierContracts"));
const ContractingProfile = lazy(() => import("./pages/ContractingProfile"));
const Challenges = lazy(() => import("./pages/Challenges"));
const Setup = lazy(() => import("./pages/admin/Setup"));
const SamHQ = lazy(() => import("./pages/admin/SamHQ"));
const SamTodo = lazy(() => import("./pages/SamTodo"));
const UnclaimedLeads = lazy(() => import("./pages/admin/UnclaimedLeads"));
const AgentDuplicates = lazy(() => import("./pages/admin/AgentDuplicates"));
const ManagerDashboard = lazy(() => import("./pages/admin/ManagerDashboard"));
const LicensingTracker = lazy(() => import("./pages/admin/LicensingTracker"));
const CommissionRecovery = lazy(() => import("./pages/admin/CommissionRecovery"));
const Join = lazy(() => import("./pages/Join"));
const HireLink = lazy(() => import("./pages/HireLink"));
const JoinLink = lazy(() => import("./pages/JoinLink"));
const ContractJoin = lazy(() => import("./pages/ContractJoin"));
const ContractingDownlines = lazy(() => import("./pages/ContractingDownlines"));
const InviteLinksAdmin = lazy(() => import("./pages/admin/InviteLinks"));
const RecruitFunnel = lazy(() => import("./pages/admin/RecruitFunnel"));
const RecoveryQueue = lazy(() => import("./pages/admin/RecoveryQueue"));
const UnlicensedAll = lazy(() => import("./pages/admin/UnlicensedAll"));
const XcelImport = lazy(() => import("./pages/admin/XcelImport"));
const AgentDetail = lazy(() => import("./pages/AgentDetail"));
const Leaderboard = lazy(() => import("./pages/Leaderboard"));
const BoardLive = lazy(() => import("./pages/BoardLive"));
const AgentManagement = lazy(() => import("./pages/AgentManagement"));
const SystemHealth = lazy(() => import("./pages/SystemHealth"));
const PrelicensingManager = lazy(() => import("./pages/PrelicensingManager"));
const MyTasks = lazy(() => import("./pages/MyTasks"));
const HiringManagerAssignments = lazy(() => import("./pages/HiringManagerAssignments"));
const GettingStarted = lazy(() => import("./pages/GettingStarted"));
const PlaqueShare = lazy(() => import("./pages/PlaqueShare"));
const MyPlaques = lazy(() => import("./pages/MyPlaques"));
const EmailDeliveryLog = lazy(() => import("./pages/EmailDeliveryLog"));
const CompTiersSettings = lazy(() => import("./pages/admin/CompTiersSettings"));
const IntegrationsSettings = lazy(() => import("./pages/admin/IntegrationsSettings"));
const loadMyDeals = () => import("./pages/MyDeals");
const MyDeals = lazy(loadMyDeals);
const SeminarControl = lazy(() => import("./pages/SeminarControl"));
const ReferralSubmit = lazy(() => import("./pages/ReferralSubmit"));
const ReferralPipeline = lazy(() => import("./pages/ReferralPipeline"));
const MyReferrals = lazy(() => import("./pages/MyReferrals"));
const MyNotifications = lazy(() => import("./pages/MyNotifications"));
const AdminStrikes = lazy(() => import("./pages/AdminStrikes"));
const MyStrikes = lazy(() => import("./pages/MyStrikes"));
// v9 Wave A complaint #19: ChargesAudit no longer mounted; route redirects.
// const ChargesAudit = lazy(() => import("./pages/ChargesAudit"));
const SocialMediaCenter = lazy(() => import("./pages/admin/SocialMediaCenter"));
const BrandCommand = lazy(() => import("./pages/admin/BrandCommand"));
const PerformanceBot = lazy(() => import("./pages/admin/PerformanceBot"));
const TelegramBot = lazy(() => import("./pages/admin/TelegramBot"));
// v9 Wave A complaint #20: ConductCommandCenter no longer mounted; route redirects.
// const ConductCommandCenter = lazy(() => import("./pages/ConductCommandCenter"));
const PreLicensing = lazy(() => import("./pages/PreLicensing"));
const BookReconciliation = lazy(() => import("./pages/BookReconciliation"));
const BookFlips = lazy(() => import("./pages/BookFlips"));
const SoldCalls = lazy(() => import("./pages/SoldCalls"));
const EasyResells = lazy(() => import("./pages/EasyResells"));
const CallTraining = lazy(() => import("./pages/CallTraining"));
const MyLeads = lazy(() => import("./pages/MyLeads"));
const LeadAccessGate = lazy(() => import("./components/leads/LeadAccessGate").then(m => ({ default: m.LeadAccessGate })));
const WorkspaceOnboarding = lazy(() => import("./components/onboarding/WorkspaceOnboarding").then(m => ({ default: m.WorkspaceOnboarding })));
const LeadManager = lazy(() => import("./pages/LeadManager"));
const LeadTraining = lazy(() => import("./pages/LeadTraining"));
const ConsumerLeadImport = lazy(() => import("./pages/ConsumerLeadImport"));
const SocialCommandCenter = lazy(() => import("./pages/SocialCommandCenter"));
const CommandCenter = lazy(() => import("./pages/command-center/CommandCenterPage"));
const ReadyModeIntegration = lazy(() => import("./pages/ReadyModeIntegration"));
const DialerCommands = lazy(() => import("./pages/DialerCommands"));
const ResetPassword = lazy(() => import("./pages/ResetPassword"));
const ContentWheel = lazy(() => import("./pages/ContentWheel"));
const ContentCommand = lazy(() => import("./pages/admin/ContentCommand"));
const OldApplicants = lazy(() => import("./pages/OldApplicants"));

// queryClient now lives in src/shared/api/queryClient.ts (smart retry + global error logging)

// wave-38 (2026-06-08): Toasters now mount on first user interaction (pointer/
// key/scroll/touch) with a 30s safety net, NOT on requestIdleCallback. Wave-37's
// live Lighthouse showed vendor-radix STILL on cold-landing transfers (47 KB gz)
// even after sonner static-imports were lazy-facaded. Root cause traced here:
// wave-17 idle-prefetched both `@/components/ui/toaster` (shadcn — pulls
// @radix-ui/react-toast = vendor-radix) and `@/components/ui/sonner` ~1s after
// mount, well inside Lighthouse's audit window. Both toaster libraries queue
// toasts to a module-level store before mount, so deferring the mount until first
// real user interaction loses no toasts — sonner + shadcn replay queued toasts
// when Toaster renders. Lighthouse runs without simulated interaction, so its
// audit window measures zero toaster fetch → vendor-radix drops off cold-landing
// transfers. Safety net (30s) covers the rare case where a silent toast (e.g.
// queryClient retry) needs to surface before the user touches the page.
function DeferredToasters() {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    let done = false;
    const arm = () => {
      if (done) return;
      done = true;
      cleanup();
      setArmed(true);
    };
    const events: Array<keyof WindowEventMap> = [
      "pointerdown",
      "keydown",
      "scroll",
      "touchstart",
    ];
    const opts: AddEventListenerOptions = { passive: true };
    const cleanup = () => events.forEach((e) => window.removeEventListener(e, arm, opts));
    events.forEach((e) => window.addEventListener(e, arm, opts));
    const safety = window.setTimeout(arm, 30000);
    return () => {
      cleanup();
      window.clearTimeout(safety);
    };
  }, []);
  if (!armed) return null;
  return (
    <Suspense fallback={null}>
      <SonnerToaster />
    </Suspense>
  );
}

// wave-23: Layout route wrapping every non-landing path with the lazy
// QueryClientProvider. Landing (`/`) is intentionally a sibling — Index.tsx +
// HeroSection.tsx wrap their own lazy Suspense blocks with LazyQueryRoot, so
// landing renders eager content (h1 + video poster + carrier marquee) without
// waiting for vendor-query to download.
// AgentProfileDrawer host — lazy so the heavy Sheet primitive + zustand store
// + agent profile components don't enter the cold-landing chain. Mounts inside
// QueryShell so it inherits the lazy QueryClientProvider for its useQuery calls.
const AgentProfileDrawer = lazy(() =>
  import("@/components/dashboard/AgentProfileDrawer").then((m) => ({ default: m.AgentProfileDrawer })),
);

// WIB 2026-10-06: lazy() only defers a chunk until first RENDER, and QueryShell
// rendered the drawer unconditionally, so every /apply, /join and /login visitor
// downloaded the admin drawer plus ~20 admin chunks (edit/deactivate/comp-level
// dialogs, radix, forms) that only staff can open. Lighthouse mobile /apply:
// 62 scripts / 432 KB, LCP 5.4s (3 of 3 runs). Mount on the first openAgent()
// and stay mounted after, so the Sheet's close animation still plays.
function AgentProfileDrawerHost() {
  const requested = useAgentProfileDrawer((s) => s.agentId !== null);
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (requested) setArmed(true);
  }, [requested]);
  if (!armed && !requested) return null;
  return (
    <Suspense fallback={null}>
      <AgentProfileDrawer />
    </Suspense>
  );
}

/** Loads the dialer line only once a line is running; every other visit pays for nothing but this check. */
function DialerLineHost() {
  const running = useDialerEngine((s) => s.run !== null);
  if (!running) return null;
  return (
    <Suspense fallback={null}>
      <GalaxyDialerEngineHost />
    </Suspense>
  );
}

/**
 * Pages agents open directly all day. Their code starts loading as soon as the session is known, instead of
 * after the shell, the role check and the access gate have each finished. This loads code only, never client data.
 */
const EARLY_PAGE_CODE: Record<string, () => Promise<unknown>> = {
  "/dashboard": loadDashboard,
  "/dashboard/production": loadMyDeals,
  "/dashboard/dialer": () => import("./pages/GalaxyDialer"),
  "/dashboard/my-leads": () =>
    Promise.all([import("./components/leads/LeadAccessGate"), import("./pages/MyLeads")]),
};

function QueryShell() {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const loadPageCode = EARLY_PAGE_CODE[pathname.replace(/\/$/, "")];
  useEffect(() => {
    if (!loadPageCode) return;
    // Fetch the requested workspace alongside its providers. Its route still controls access.
    // empty-catch-allow:dashboard-prefetch — route rendering handles any chunk failure.
    loadAuthenticatedShell().catch(() => {});
    if (user) loadPageCode().catch(() => {}); // empty-catch-allow:dashboard-prefetch
  }, [loadPageCode, user]);
  return (
    <LazyQueryRoot>
      {/* The dialer line below must outlive everything else here: unmounting it hangs up the call. A page that
          fails stays inside this boundary, and each background widget fails on its own. */}
      <ErrorBoundary resetKey={pathname}>
        <Outlet />
      </ErrorBoundary>
      {/* Global agent profile drawer — any surface in the app can call
          openAgentProfile(agentId) and the deep profile slides in over
          whatever page Sam is on. 2026-06-15 directive. */}
      <ErrorBoundary silent><AgentProfileDrawerHost /></ErrorBoundary>
      <DialerLineHost />
      {user ? (
        <ErrorBoundary silent>
          <Suspense fallback={null}>
            <GalaxyMergeAskListener userId={user.id} />
          </Suspense>
        </ErrorBoundary>
      ) : null}
    </LazyQueryRoot>
  );
}

// Page loading fallback — the shared layout-shaped skeleton (no splash, no glow).
function PageLoader() {
  return <PageSkeleton fullScreen />;
}

const App = () => (
  <ErrorBoundary>
    <MotionConfig reducedMotion="user">
    <AuthProvider>
      <SidebarProvider>
        <ErrorBoundary silent><DeferredToasters /></ErrorBoundary>
          <DemoModeBanner />
          <AuroraBackground />
          <ConfirmProvider>
          <BrowserRouter>
            {/* MP-519: INSIDE the router on purpose. This banner decides whether
                to arm from the current path, and outside <BrowserRouter> a
                client-side <Link> click changes the URL without re-rendering it
                -- so the login-route arm MP-517 added only ever fired on a cold
                load. Being here is load-bearing: hoist it back out and
                useLocation() throws on mount rather than silently freezing the
                route it reads. In-flow DOM order is unchanged (AuroraBackground
                is fixed / -z-10 / pointer-events-none, and Suspense,
                ConfirmProvider and BrowserRouter each render no DOM node), so
                the sticky banner still sits directly under DemoModeBanner. */}
            <ErrorBoundary silent>
              <Suspense fallback={null}>
                <SupabaseHealthBanner />
              </Suspense>
            </ErrorBoundary>
            <ScrollToTop />
            <RouteTelemetry />
            {/* Self-referencing canonical per route. index.html ships one static
                canonical (homepage); without this every SPA route declared the
                homepage as its canonical and Google deduped the funnel onto "/".
                Inside the router on purpose — useLocation() throws outside it. */}
            <RouteCanonical />
            <Suspense fallback={<PageLoader />}>
              <Routes>
                {/* Landing route — bare. No QCP wrapper at this level.
                    Index.tsx + HeroSection.tsx wrap their own lazy Suspense blocks
                    with LazyQueryRoot so the eager render path (h1 + video poster +
                    carrier marquee) does NOT pull vendor-query into the cold-landing
                    preload chain. wave-23 (2026-06-06). */}
                <Route path="/" element={<Index />} />
                {/* The public video page has no queries and can render before QueryShell loads. */}
                <Route path="/vsl" element={<Vsl />} />
                {/* QueryShell layout — every non-landing path inherits the lazy
                    QueryClientProvider. log-numbers redirect + NotFound stay outside
                    because they make zero useQuery calls. */}
                <Route element={<QueryShell />}>
                <Route path="/careers" element={<CareersIndex />} />
                <Route path="/careers/:state" element={<StateCareerLanding />} />
                  <Route path="/apply" element={<Apply />} />
                  <Route path="/share/:token" element={<SharePage />} />
                  {/* The old public contracting intake is retired (it posted to a spreadsheet and a private channel). Old
                      emails, bookmarks and shared links still arrive here and are sent to the signed-in contracting
                      profile; someone who is not signed in is asked to sign in first and then lands on it. */}
                  <Route path="/start-contracting" element={<LegacyWorkspaceRedirect to="/dashboard/contracting-profile" />} />
                  <Route path="/apply/success" element={<ApplySuccess />} />
                  <Route path="/apply/success/licensed" element={<ApplySuccessLicensed />} />
                  <Route path="/apply/success/unlicensed" element={<ApplySuccessUnlicensed />} />
                  <Route path="/unlicensed-overview" element={<UnlicensedOverview />} />
                  {/* Public status page — applicant can return at any time and see
                      assigned manager, next seminar, status step. Powered by
                      get_application_status() RPC (SECURITY DEFINER, anon-callable). */}
                  <Route path="/status/:applicationId" element={<ApplicationStatus />} />
                  <Route path="/get-licensed" element={<GetLicensed />} />
                  {/* Mirror of apex-resources.vercel.app harvest — courses,
                      PDFs, scripts, and recorded presentations, on-site. */}
                  <Route path="/resources/licensing" element={<ResourcesLicensing />} />
                  {/* Training index — landing hub for licensed agents. */}
                  <Route path="/training" element={<TrainingIndex />} />
                  <Route path="/login" element={<Login />} />
                  {/* PL-014 — landing for Supabase password-reset email links */}
                  <Route path="/reset-password" element={<ResetPassword />} />
                  <Route path="/signup" element={<Signup />} />
                  <Route path="/join" element={<Join />} />
                  {/* MP-233 magic hire link — public, token-gated, above any auth wall */}
                  <Route path="/hire/:token" element={<HireLink />} />
                  {/* MP-234 magic join/prospect link — public, token-gated,
                      share-only (never in nav). Creates an application row and
                      fans out via existing DB triggers (applicant onboarding
                      email for unlicensed; licensed-app alert for licensed). */}
                  <Route path="/join/:token" element={<JoinLink />} />
                  {/* MP-304: the ONE contracting link a manager sends. Public, slug = manager's ref_slug. Captures
                      the recruit once (NPN/email/mobile validated by the database), queues the Ethos leg, then hands
                      the browser to that manager's MGN Agent Hub link (host-allowlisted). */}
                  <Route path="/contract/:slug" element={<ContractJoin />} />
                  {/* /agent-signup is the canonical recruiting URL referenced from
                      Install.tsx and recruiting CTAs. /join remains the separate
                      combined sign-in / create-account flow used by existing links. */}
                  <Route path="/agent-signup" element={<AgentSignup />} />
                  {/* /claim — one public link for the whole team at once. Unlike
                      /agent-signup (needs a ?ref= code, creates a NEW agent row)
                      this MATCHES the record that already exists and attaches a
                      login to it. /activate is an alias so either reads fine in
                      a group message. */}
                  {/* Where every email's Unsubscribe link lands (the unsubscribe edge function 302s here). Public; the opt-out is written only on the button press. */}
                  <Route path="/unsubscribe" element={<Unsubscribe />} />
                  <Route path="/claim" element={<ClaimAccount />} />
                  <Route path="/activate" element={<ClaimAccount />} />
                  <Route path="/agent-login" element={<AgentNumbersLogin />} />
                  <Route path="/agent/:userId" element={<PublicAgentLanding />} />
                  <Route path="/magic-login" element={<MagicLogin />} />
                  <Route path="/booking/:event" element={<GalaxyBooking />} />
                  <Route path="/welcome" element={<Welcome />} />
                  <Route path="/schedule-call" element={<ScheduleCall />} />
                  {/* Public, token-gated assistant intake — Sam texts the link
                      to his assistant; assistant submits a candidate + time and
                      gets a one-tap Google Calendar TEMPLATE URL. No login. */}
                  <Route path="/assistant/interviews" element={<AssistantInterviewForm />} />
                  <Route path="/pending-approval" element={<PendingApproval />} />
                  {/* Legal compatibility URLs stay public and retain query/hash context. */}
                  <Route path="/client-service" element={<ClientService />} />
                  <Route path="/privacy" element={<Privacy />} />
                  <Route path="/privacy-policy" element={<LegacyWorkspaceRedirect to="/privacy" />} />
                  <Route path="/terms" element={<Terms />} />
                  <Route path="/terms-of-service" element={<LegacyWorkspaceRedirect to="/terms" />} />
                  <Route path="/disclosures" element={<Disclosures />} />
                  <Route path="/install" element={<Install />} />
                  {/* Cross-agent search and edits are an admin operation. Agents
                      record their own activity on /numbers. */}
                  <Route path="/apex-daily-numbers" element={<ProtectedRoute requireAdmin><LogNumbers /></ProtectedRoute>} />
                  <Route path="/links" element={<LinksPage />} />
                  {/* The seminar is retired (2026-10-15, per Sam). /seminar took registrations
                      for sessions that no longer run; recruits now go to /apply. */}
                  <Route path="/seminar" element={<LegacyWorkspaceRedirect to="/apply" />} />
                  <Route path="/leads" element={<LeadsLanding />} />
                  <Route path="/contact" element={<Contact />} />
                  <Route path="/storefront" element={<Storefront />} />
                  {/* Agency owners: plug a whole agency into Galaxy (Sam 2026-12-09). */}
                  <Route path="/agency" element={<AgencyPartners />} />
                  <Route path="/agencies" element={<AgencyPartners />} />
                  <Route path="/partners" element={<AgencyPartners />} />
                  <Route path="/get-leads" element={<LeadsLanding />} />
                  <Route path="/dialer" element={<LeadsLanding />} />
                  <Route path="/data-deletion" element={<DataDeletion />} />
                  <Route path="/delete-my-data" element={<DataDeletion />} />
                  <Route path="/checkin" element={<ApplicantCheckin />} />
                  <Route path="/daily-checkin" element={<ApplicantCheckin />} />
                  {/* field-checkin route removed */}
                  <Route path="/agent-flow" element={<AgentFlow />} />
                  {/* Studio shares the daily poster editions with the signed-in award wall. */}
                  <Route path="/awards" element={<ProtectedRoute requireAdmin><DailyAwards studio /></ProtectedRoute>} />
                  <Route path="/awards/legacy" element={<ProtectedRoute requireAdmin><AwardGraphics /></ProtectedRoute>} />
                  {/* Public plaque share — no auth required */}
                  <Route path="/plaque/:slug" element={<PlaqueShare />} />
                  {/* 2026-06-16 Sam directive: short recruiting links.
                      galaxyfinancial.org/r/sjames01 -> /apply?ref=sjames01
                      Resolves via the existing resolve-ref-slug edge fn so
                      every variant Sam shares (uppercase, lowercase, with
                      or without spaces) lands on the right recruiter.
                      PUBLIC on purpose: recruits have no login. Until
                      2026-10-15 this sat inside the authenticated shell, so a
                      logged-out tap was bounced to /login (11 of the 23
                      anonymous taps on record hit the sign-in page next; one
                      reached /apply). The visitor's own ?utm_* and #hash now
                      ride along with the code. */}
                  <Route path="/r/:code" element={<RecruitingShortLink />} />
                  {/* Authenticated shell - sidebar mounted once */}
                  <Route element={<AuthenticatedShell />}>
                    {/* Launch dashboard: role preview, live source-of-truth
                        numbers, and agent/manager/admin views live here.
                        The old command center stays available below. */}
                    <Route path="/dashboard" element={<Dashboard />} />
                    {/* Unified APEX OS destinations. Legacy URLs below remain
                        as redirects so bookmarks keep their filters/query. */}
                    <Route path="/dashboard/recruiting" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va", "recruiter"]}><DashboardApplicants /></ProtectedRoute>} />
                    {/* Call now (2026-12-09): one recruit, one tap to mark the call, next person. The page decides who sees what:
                        applicants for the owner and recruiting staff (same people as the call list), My agents for a team
                        lead's own downline, and the access message for anyone else. A team lead is known only to the
                        database (manager flag or mode, not always the manager role), so a role gate here locked 14 of 16 out. */}
                    <Route path="/dashboard/recruiting/call-now" element={<ProtectedRoute><RecruitCallNow /></ProtectedRoute>} />
                    <Route path="/dashboard/recruiting/pipeline" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va", "recruiter"]}><RecruitingPipeline /></ProtectedRoute>} />
                    {/* Licensed agents to bring on (2026-11-12): the Licensed Inbox as a recruiting tab. Staff only, same as before. */}
                    <Route path="/dashboard/recruiting/licensed" element={<ProtectedRoute requireAdmin allowRoles={["va_manager", "va"]}><LicensedInbox /></ProtectedRoute>} />
                    <Route path="/dashboard/recruiting/interviews" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va", "recruiter"]}><Interviews /></ProtectedRoute>} />
                    <Route path="/dashboard/recruiting/follow-ups" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va", "recruiter"]}><InterviewRecovery /></ProtectedRoute>} />
                    <Route path="/dashboard/recruiting/hires" element={<LegacyWorkspaceRedirect to="/dashboard/recruiting" />} />
                    <Route path="/dashboard/recruiting/training" element={<LegacyWorkspaceRedirect to="/dashboard/training" />} />
                    <Route path="/dashboard/recruiting/training/library" element={<LegacyWorkspaceRedirect to="/dashboard/training/library" />} />
                    <Route path="/dashboard/recruiting/training/library/course/:courseId" element={<LegacyWorkspaceRedirect to="/dashboard/training/library/course/:courseId" />} />
                    <Route path="/dashboard/recruiting/training/sales-course" element={<LegacyWorkspaceRedirect to="/dashboard/training/sales-course" />} />
                    <Route path="/dashboard/recruiting/training/progress" element={<LegacyWorkspaceRedirect to="/dashboard/training/progress" />} />
                    <Route path="/dashboard/recruiting/training/content" element={<LegacyWorkspaceRedirect to="/dashboard/training/content" />} />
                    <Route path="/dashboard/recruiting/training/annuities" element={<LegacyWorkspaceRedirect to="/dashboard/training/annuities" />} />
                    {/* MP-338: training lives at a findable URL. It was filed
                        under /dashboard/recruiting/* — "recruiting other
                        agents" — which is exactly why an agent hunting for a
                        script never opened it. These are the canonical paths
                        the sidebar and the dashboard card now link; the
                        /dashboard/recruiting/training/* routes above redirect
                        here so every shared link keeps its filter and course. */}
                    <Route path="/dashboard/training" element={<ProtectedRoute><ApexTrainingEntry /></ProtectedRoute>} />
                  <Route path="/dashboard/onboarding" element={<ProtectedRoute><WorkspaceOnboarding /></ProtectedRoute>} />
                    <Route path="/dashboard/training/library" element={<ProtectedRoute><TrainingHub /></ProtectedRoute>} />
                    <Route path="/dashboard/training/library/course/:courseId" element={<ProtectedRoute><TrainingHubCourse /></ProtectedRoute>} />
                    <Route path="/dashboard/training/sales-course" element={<ProtectedRoute><CourseCatalog /></ProtectedRoute>} />
                    <Route path="/dashboard/training/progress" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va", "recruiter"]}><CourseProgress /></ProtectedRoute>} />
                    <Route path="/dashboard/training/content" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va", "recruiter"]}><CourseContent /></ProtectedRoute>} />
                    <Route path="/dashboard/training/annuities" element={<ProtectedRoute><AnnuityTraining /></ProtectedRoute>} />
                    {/* Every authenticated agent can open Team. Server RPCs scope
                        the roster to self + recursive downline; staff keep their
                        agency-wide operating view. */}
                    <Route path="/dashboard/team" element={<ProtectedRoute><DashboardCRM /></ProtectedRoute>} />
                    {/* MP-ETHOS-CALLSHEET: any signed-in agent may open it; ethos_call_sheet() decides whose rows they get (owner: all, leader: own hierarchy, anyone else: none). */}
                    <Route path="/dashboard/onboarding-master" element={<ProtectedRoute requireAdmin><OwnerOnboarding /></ProtectedRoute>} />
                    <Route path="/dashboard/team-recovery" element={<ProtectedRoute><TeamRecovery /></ProtectedRoute>} />
                    <Route path="/dashboard/ethos-call-sheet" element={<LegacyWorkspaceRedirect to="/dashboard/team-recovery?tab=call-sheet" />} />
                    <Route path="/dashboard/carrier-command" element={<ProtectedRoute requireAdmin><SamOnlyRoute><CarrierCommand /></SamOnlyRoute></ProtectedRoute>} />
                  <Route path="/dashboard/recruiting-links" element={<ProtectedRoute requireAdmin><RecruitingLinks /></ProtectedRoute>} />
                  {/* §11: the Content page (approval queue + invite list) is the Launch Board's Queue tab now. Single hop. */}
                  <Route path="/dashboard/content" element={<LegacyWorkspaceRedirect to="/dashboard/launch-board?tab=queue" />} />
                    <Route path="/dashboard/call-lab" element={<ProtectedRoute><CallLab /></ProtectedRoute>} />
                    {/* Learn > My recordings / Team recordings: call_recordings_list() scopes the rows, call_audio_for() the audio. */}
                    <Route path="/dashboard/recordings" element={<ProtectedRoute><CallRecordings /></ProtectedRoute>} />
                    <Route path="/dashboard/call-lab/live/:id" element={<ProtectedRoute><CallLabLive /></ProtectedRoute>} />
                    <Route path="/dashboard/call-lab/report/:id" element={<ProtectedRoute><CallLabReport /></ProtectedRoute>} />
                    <Route path="/dashboard/contracting" element={<ProtectedRoute requireAdmin><CarrierContracts /></ProtectedRoute>} />
                    {/* The page the contracting email and link open: signed-in, prefilled, writes only the caller's own profile. */}
                    <Route path="/dashboard/contracting-profile" element={<ProtectedRoute><ContractingProfile /></ProtectedRoute>} />
                    {/* MP-304: a manager's Ethos lane — their one link, add/upload downlines, the board. Scoped in SQL. */}
                    <Route path="/dashboard/grow" element={<ProtectedRoute><ContractingDownlines /></ProtectedRoute>} />
                    {/* The first name of the page; kept so a link already shared still opens it. */}
                    <Route path="/dashboard/contracting/downlines" element={<ProtectedRoute><LegacyWorkspaceRedirect to="/dashboard/grow" /></ProtectedRoute>} />
                    {/* The retired process's pages (contracts board, operations, audit, Aflac sends, cases, Ethos sheet) go to the review. */}
                    <Route path="/dashboard/contracting/contracts" element={<LegacyWorkspaceRedirect to="/dashboard/contracting/documents" />} />
                    <Route path="/dashboard/contracting/carriers" element={<ProtectedRoute requireAdmin><CarrierContracts /></ProtectedRoute>} />
                    <Route path="/dashboard/contracting/ops" element={<LegacyWorkspaceRedirect to="/dashboard/contracting" />} />
                    <Route path="/dashboard/contracting/requests" element={<ProtectedRoute requireAdmin><LegacyWorkspaceRedirect to="/dashboard/contracting" /></ProtectedRoute>} />
                    <Route path="/dashboard/contracting/history" element={<ProtectedRoute requireAdmin><CarrierContracts /></ProtectedRoute>} />
                    <Route path="/dashboard/contracting/documents" element={<ProtectedRoute requireAdmin><CarrierContracts /></ProtectedRoute>} />
                    <Route path="/dashboard/contracting/audit" element={<LegacyWorkspaceRedirect to="/dashboard/contracting" />} />
                    <Route path="/dashboard/contracting/ethos" element={<LegacyWorkspaceRedirect to="/dashboard/team?view=contracting" />} />
                    <Route path="/dashboard/contracting/aflac" element={<LegacyWorkspaceRedirect to="/dashboard/contracting" />} />
                    <Route path="/dashboard/contracting/cases" element={<LegacyWorkspaceRedirect to="/dashboard/team?view=contracting" />} />
                    <Route path="/dashboard/retention" element={<LegacyWorkspaceRedirect to="/dashboard/finances" />} />
                    <Route path="/dashboard/production" element={<ProtectedRoute><MyDeals /></ProtectedRoute>} />
                    {/* Agency-wide business analytics: carrier performance, agents needing
                      attention, inactive-agent rollups. Had NO admin gate and the page
                      itself had none either, so any logged-in agent could open it. The
                      views behind it are staff-guarded now too — this is the second lock,
                      not the only one. */}
                  <Route path="/dashboard/analytics" element={<ProtectedRoute requireAdmin><BusinessAnalytics /></ProtectedRoute>} />
                    <Route path="/dashboard/community" element={<ProtectedRoute><Announcements /></ProtectedRoute>} />
                    <Route path="/dashboard/resources" element={<ProtectedRoute><Resources /></ProtectedRoute>} />
                    <Route path="/dashboard/import" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager"]}><XcelImport /></ProtectedRoute>} />
                    <Route path="/dashboard/nova" element={<ProtectedRoute><HelpCenter /></ProtectedRoute>} />
                    <Route path="/dashboard/admin" element={<ProtectedRoute requireAdmin><DashboardCommandCenter /></ProtectedRoute>} />
                    {/* VA Manager (Milver) portal — create/monitor/disable sub-VA
                        accounts. Admins + va_manager role only. */}
                    <Route path="/va-team" element={<ProtectedRoute requireAdmin allowRoles={["va_manager"]}><VaManagerPortal /></ProtectedRoute>} />
                    <Route path="/dashboard/apex-control" element={<ProtectedRoute requireAdmin><ApexControl /></ProtectedRoute>} />
                    <Route path="/dashboard/launch-board" element={<ProtectedRoute requireAdmin><SamOnlyRoute><ContentAccessGate><LaunchBoard /></ContentAccessGate></SamOnlyRoute></ProtectedRoute>} />
                    <Route path="/dashboard/money-inbox" element={<ProtectedRoute requireAdmin><SamOnlyRoute><MoneyInbox /></SamOnlyRoute></ProtectedRoute>} />
                    <Route path="/dashboard/agencies" element={<ProtectedRoute requireAdmin><Agencies /></ProtectedRoute>} />
                    <Route path="/dashboard/builders" element={<ProtectedRoute requireAdmin><BuildersDashboard mode="builders" /></ProtectedRoute>} />
                    <Route path="/dashboard/builders/:builderId" element={<ProtectedRoute requireAdmin><BuildersDashboard mode="builders" /></ProtectedRoute>} />
                    <Route path="/dashboard/managers" element={<LegacyWorkspaceRedirect to="/dashboard/team" />} />
                    <Route path="/dashboard/billers" element={<LegacyWorkspaceRedirect to="/dashboard/team" />} />
                    <Route path="/dashboard/agency-owners" element={<ProtectedRoute requireAdmin><BuildersDashboard mode="agencyOwners" /></ProtectedRoute>} />
                    <Route path="/dashboard/legacy" element={<ProtectedRoute requireAdmin><DashboardCommandCenter /></ProtectedRoute>} />
                    {/* 2026-06-17 Sam directive: native daily flow at /dashboard/today
                        (replaces Todoist dep). Tap-circle UI · phone-first. */}
                    {/* MP-239 (2026-07-05, restored 2026-07-06): unified /today — income tasks + appointments + hot prospects */}
                    <Route path="/dashboard/today" element={<ProtectedRoute><DashboardToday /></ProtectedRoute>} />
                    <Route path="/dashboard/applicants" element={<LegacyWorkspaceRedirect to="/dashboard/recruiting" />} />
                    {/* Manager self-serve: view their referrals + drop new ones (Sam 2026-06-03) */}
                    <Route path="/admin/my-applicants" element={<ProtectedRoute requireAdmin allowManagers><MyApplicants /></ProtectedRoute>} />
                    <Route path="/admin/add-referral" element={<ProtectedRoute requireAdmin allowManagers><AddReferral /></ProtectedRoute>} />
                    {/* MP-234 magic invite links admin (hire + join). Share-only —
                        never rendered in nav. Direct URL only. */}
                    <Route path="/admin/invite-links" element={<ProtectedRoute requireAdmin allowManagers><InviteLinksAdmin /></ProtectedRoute>} />
                    {/* PL-SAM-2026-06-03-001: uncontacted-first recruiting queue. v_recruiting_inbox is SECURITY INVOKER so RLS scopes rows per role. */}
                    <Route path="/admin/recruiting-inbox" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                    {/* Sam-adjudication for unresolved agent identity dup pairs (same AgentLink /
                        InsuraCloud id, or same name). The CRM-consolidation wave turned this into a
                        redirect, but apex-doctor Check #14 still mails Sam this URL weekly and CRM
                        has no merge action — so the page is back on its own route. */}
                    <Route path="/admin/agent-duplicates" element={<ProtectedRoute requireAdmin><AgentDuplicates /></ProtectedRoute>} />
                    {/* Stale-recovery panel — admins/managers only. v_stale_applicants
                        feeds it. Additive: doesn't touch DashboardApplicants. */}
                    <Route path="/dashboard/stale-recovery" element={<ProtectedRoute requireAdmin allowManagers><StaleRecovery /></ProtectedRoute>} />
                    <Route path="/dashboard/accounts" element={<ProtectedRoute requireAdmin><DashboardAccounts /></ProtectedRoute>} />
                    <Route path="/dashboard/offers" element={<ProtectedRoute requireAdmin><LegacyWorkspaceRedirect to="/dashboard/help?tab=desk" /></ProtectedRoute>} />
                    <Route path="/dashboard/xcel-pipeline" element={<ProtectedRoute requireAdmin><XcelPipeline /></ProtectedRoute>} />
                    <Route path="/dashboard/settings" element={<Settings />} />
                    <Route path="/dashboard/settings/agency" element={<ProtectedRoute requireAdmin><Settings /></ProtectedRoute>} />
                    <Route path="/dashboard/settings/notifications" element={<Settings />} />
                    <Route path="/dashboard/settings/security" element={<Settings />} />
                    <Route path="/dashboard/settings/billing" element={<ProtectedRoute requireAdmin><Settings /></ProtectedRoute>} />
                    <Route path="/dashboard/settings/nova-pro" element={<Settings />} />
                    <Route path="/dashboard/settings/deleted-leads" element={<ProtectedRoute requireAdmin><DeletedLeadsVault /></ProtectedRoute>} />
                    {/* 2026-06-15 — Sam clarified by voice: "CRM" in his head = AGENT CRM
                        (the team view at DashboardCRM), NOT the client book of business.
                        Restored direct mount; /dashboard/clients stays for the client pipeline. */}
                    <Route path="/dashboard/clients" element={<LegacyWorkspaceRedirect to="/dashboard/agent-pipeline" />} />
                    <Route path="/dashboard/crm" element={<LegacyWorkspaceRedirect to="/dashboard/team" />} />
                    <Route path="/dashboard/aged-leads" element={<DashboardAgedLeads />} />
                    <Route path="/dashboard/command" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                    <Route path="/dashboard/team/next-step" element={<ProtectedRoute requireAdmin allowManagers><ManagerNextStepBoard /></ProtectedRoute>} />
                    <Route path="/dashboard/recruits" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va"]}><RecruitPipeline /></ProtectedRoute>} />
                    <Route path="/admin/next-step/stuck" element={<ProtectedRoute requireAdmin><AdminStuckPool /></ProtectedRoute>} />
                    <Route path="/admin/next-step/funnel-health" element={<ProtectedRoute requireAdmin><AdminFunnelHealth /></ProtectedRoute>} />
                    {/* WP8 2026-11-10: the cohort funnel (v_recruit_funnel_cohort, admin-gated in the DB too) */}
                    <Route path="/admin/recruit-funnel" element={<ProtectedRoute requireAdmin><RecruitFunnel /></ProtectedRoute>} />
                    {/* 2026-06-17 Sam: surface every licensed agent missing course email + bulk send */}
                    <Route path="/admin/email-gaps" element={<ProtectedRoute requireAdmin><AdminEmailGaps /></ProtectedRoute>} />
                    <Route path="/admin/policy-leads" element={<ProtectedRoute requireAdmin><AdminPolicyLeads /></ProtectedRoute>} />
                    {/* 2026-07-05: agents missing insuracloud_user_id (AL user id) — accept suggestion or paste id */}
                    <Route path="/admin/missing-al-link" element={<ProtectedRoute requireAdmin><AdminMissingAlLink /></ProtectedRoute>} />
                    {/* 2026-07-25: month-agnostic replacement for the deleted June Hires Punch List.
                        8-rung onboarding sequence per active agent; rung 2 deep-links to /admin/missing-al-link. */}
                    <Route path="/dashboard/onboarding-ladder" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va"]}><OnboardingLadder /></ProtectedRoute>} />
                    {/* MP-232 regression restore: licensed applicants need the immediate-call inbox. */}
                    <Route path="/admin/licensed-inbox" element={<LegacyWorkspaceRedirect to="/dashboard/recruiting/licensed" />} />
                    {/* Executable Welcome Aboard toolkit: persisted licensed/unlicensed paths,
                        30/60/90-day milestones, and career qualification calculator. */}
                    <Route path="/admin/apex-toolkit" element={<LegacyWorkspaceRedirect to="/dashboard/training" />} />
                    {/* 2026-07-05 Sam: unlicensed → licensed recovery queue for assistants. Sorted by cohort proximity to licensed. Tap-to-call. */}
                    <Route path="/admin/recovery-queue" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va"]}><RecoveryQueue /></ProtectedRoute>} />
                    {/* 2026-07-05 Sam: full unlicensed roster w/ VA assignment + ghosted-30d+ filter. */}
                    <Route path="/admin/unlicensed-all" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager", "va"]}><UnlicensedAll /></ProtectedRoute>} />
                    {/* 2026-07-07 Sam: raw Xcel DataExport CSV upload → xcel-csv-ingest edge fn (MP-250). */}
                    {/* XCEL import writes bulk data — va_manager yes, sub-VAs no. */}
                    <Route path="/admin/xcel-import" element={<ProtectedRoute requireAdmin allowManagers allowRoles={["va_manager"]}><XcelImport /></ProtectedRoute>} />
                    {/* 2026-07-01 Sam: producer weekly trend + 3-week drop alert — Daniel-didn't-know use case */}
                    <Route path="/admin/producer-trends" element={<ProtectedRoute requireAdmin><LegacyWorkspaceRedirect to="/dashboard/producer-trends" /></ProtectedRoute>} />
                    <Route path="/dashboard/producer-trends" element={<ProtectedRoute requireAdmin><AdminProducerTrends /></ProtectedRoute>} />
                    {/* MP-230 (2026-07-01): AgentLink Backfill UI removed per Sam directive; keep redirect for old bookmarks. */}
                    <Route path="/admin/agentlink-backfill" element={<LegacyWorkspaceRedirect to="/dashboard/book-of-business" />} />
                    <Route path="/dashboard/client-service" element={<ProtectedRoute><ClientServiceWorklist /></ProtectedRoute>} />
                    <Route path="/dashboard/clients/:clientId" element={<ProtectedRoute><ClientDetail /></ProtectedRoute>} />
                    {/* Seminar control: admins, managers, and active presenters
                        explicitly flagged with agents.is_presenting=true. */}
                    <Route path="/dashboard/seminar" element={<ProtectedRoute requireAdmin allowManagers allowPresenters><SeminarControl /></ProtectedRoute>} />
                    <Route path="/dashboard/seminar-control" element={<ProtectedRoute requireAdmin allowManagers allowPresenters><LegacyWorkspaceRedirect to="/dashboard/seminar" /></ProtectedRoute>} />
                    <Route path="/dashboard/my-inbox" element={<ProtectedRoute requireAdmin><LegacyWorkspaceRedirect to="/dashboard/recruiting?queue=overdue" /></ProtectedRoute>} />
                    {/* Manager referral pipeline: admin or manager. */}
                    <Route path="/dashboard/referrals" element={<ProtectedRoute requireAdmin allowManagers><ReferralPipeline /></ProtectedRoute>} />
                    {/* Agent self-service: any authenticated user. */}
                    <Route path="/dashboard/referrals/mine" element={<ProtectedRoute><MyReferrals /></ProtectedRoute>} />
                    <Route path="/dashboard/referrals/new" element={<ProtectedRoute><ReferralSubmit /></ProtectedRoute>} />
                    <Route path="/dashboard/notifications/mine" element={<ProtectedRoute><MyNotifications /></ProtectedRoute>} />
                    <Route path="/agent-portal" element={<ProtectedRoute><AgentCommandDashboard /></ProtectedRoute>} />
                    <Route path="/agent-dashboard" element={<LegacyWorkspaceRedirect to="/agent-portal" />} />
                    <Route path="/agent-portal/legacy" element={<LegacyWorkspaceRedirect to="/agent-portal" />} />
                    <Route path="/onboarding-course" element={<LegacyWorkspaceRedirect to="/dashboard/training/sales-course" />} />
                    <Route path="/course-catalog" element={<LegacyWorkspaceRedirect to="/dashboard/training/sales-course" />} />
                    {/* Training Hub — live apex-resources content rendered in-app
                        (recordings / courses / library). Content API stays the
                        apex-resources admin portal; progress in hub_course_progress. */}
                    <Route path="/dashboard/training-hub" element={<LegacyWorkspaceRedirect to="/dashboard/training/library" />} />
                    <Route path="/dashboard/training-hub/course/:courseId" element={<LegacyWorkspaceRedirect to="/dashboard/training/library/course/:courseId" />} />
                    <Route path="/course-progress" element={<LegacyWorkspaceRedirect to="/dashboard/training/progress" />} />
                    <Route path="/course-progress/content" element={<LegacyWorkspaceRedirect to="/dashboard/training/content" />} />
                    <Route path="/numbers" element={<Numbers />} />
                    <Route path="/purchase-leads" element={<PurchaseLeads />} />
                    {/* Had NO route guard at all while every sibling recruiting route required
                        a role. The page scopes its own data by caller, but an ungated route
                        is one refactor away from being the leak. */}
                    <Route path="/dashboard/call-center" element={<ProtectedRoute><CallCenter /></ProtectedRoute>} />
                    {/* MP-311 pilot: the dialer framed in the portal. /dialer stays the public leads page. */}
                    <Route path="/dashboard/dialer" element={<ProtectedRoute><GalaxyDialer /></ProtectedRoute>} />
                    {/* Owner's floor analytics. The RPC behind it is owner-only; the route gate is belt and braces. */}
                    <Route path="/dashboard/dialer-analytics" element={<ProtectedRoute requireAdmin><GalaxyDialerAnalytics /></ProtectedRoute>} />
                     {/* v9 Wave A complaint #2: /dashboard/leads is retired, and so are
                         /dashboard/inbound-leads and /dashboard/inbound further down. All three
                         land on the old command center at /dashboard/admin, where their former
                         redirect chains ended. The recruiting worklist is /dashboard/recruiting. */}
                     <Route path="/dashboard/leads" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                     {/* v9 social dashboard: cross-platform IG / TikTok / YT / Snap analytics */}
                     <Route path="/dashboard/social" element={<ProtectedRoute requireAdmin><SocialDashboard /></ProtectedRoute>} />
                     {/* v9 calls cockpit: Google Calendar → apex_scheduled_calls → pre-filled inbound */}
                     <Route path="/dashboard/calls-today" element={<ProtectedRoute><CallsTodayCockpit /></ProtectedRoute>} />
                     {/* v18 admin-only whale recruiting tracker */}
                     <Route path="/dashboard/whales" element={<ProtectedRoute requireAdmin><WhaleRecruiting /></ProtectedRoute>} />
                     {/* v22 Wave B: carrier contracts and links hub for every authenticated role. */}
                     <Route path="/dashboard/contracts" element={<ProtectedRoute><ContractingDownlines contracts /></ProtectedRoute>} />
                     {/* v22 Wave H: challenges/gamification */}
                     <Route path="/dashboard/challenges" element={<ProtectedRoute><Challenges /></ProtectedRoute>} />
                     <Route path="/dashboard/recruiter" element={<RecruiterDashboard />} />
                     {/* Recruit pipeline — applicants/license/contracting flow. Was /agent-pipeline. */}
                     <Route path="/recruit-pipeline" element={<ProtectedRoute><LegacyWorkspaceRedirect to="/dashboard/recruit-pipeline" /></ProtectedRoute>} />
                     <Route path="/dashboard/recruit-pipeline" element={<ProtectedRoute><AgentPipeline /></ProtectedRoute>} />
                     {/* Agent Pipeline — client/policy servicing book of business. */}
                     <Route path="/agent-pipeline" element={<LegacyWorkspaceRedirect to="/dashboard/agent-pipeline" />} />
                     <Route path="/dashboard/agent-pipeline" element={<ProtectedRoute><ClientPipeline /></ProtectedRoute>} />
                     <Route path="/dashboard/client-pipeline" element={<LegacyWorkspaceRedirect to="/dashboard/agent-pipeline" />} />
                     <Route path="/dashboard/inbound-leads" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                     <Route path="/dashboard/inbound" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                     <Route path="/dashboard/calendar" element={<CalendarPage />} />
                     <Route path="/dashboard/my-day" element={<ProtectedRoute requireAdmin><SamOnlyRoute><MyDay /></SamOnlyRoute></ProtectedRoute>} />
                     <Route path="/dashboard/notifications" element={<ProtectedRoute requireAdmin><NotificationHub /></ProtectedRoute>} />
                     <Route path="/dashboard/planner" element={<ProtectedRoute requireAdmin><AdminCalendar /></ProtectedRoute>} />
                     <Route path="/dashboard/headhunters-calendar" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                     {/* MP-264: VAs book every one of these calls — they need to see
                         the queue and the applicant names behind it. */}
                     <Route path="/dashboard/interviews" element={<LegacyWorkspaceRedirect to="/dashboard/calendar" />} />
                     <Route path="/dashboard/interview-recovery" element={<LegacyWorkspaceRedirect to="/dashboard/recruiting" />} />
                     {/* MP-264: 60% of everyone who has ever produced is dark. */}
                     <Route path="/dashboard/reactivation" element={<ProtectedRoute requireAdmin allowManagers><ProducerReactivation /></ProtectedRoute>} />
                     <Route path="/dashboard/hierarchy" element={<LegacyWorkspaceRedirect to="/dashboard/team" />} />
                     <Route path="/dashboard/team-hierarchy" element={<LegacyWorkspaceRedirect to="/dashboard/team" />} />
                       <Route path="/dashboard/inbox" element={<ProtectedRoute requireAdmin><InboxPage /></ProtectedRoute>} />
                       <Route path="/dashboard/automation" element={<ProtectedRoute requireAdmin><AutomationHub /></ProtectedRoute>} />
                       <Route path="/dashboard/book-of-business" element={<ProtectedRoute requireAdmin allowManagers><BookOfBusiness /></ProtectedRoute>} />
                       <Route path="/dashboard/business-analytics" element={<LegacyWorkspaceRedirect to="/dashboard/analytics" />} />
                       <Route path="/dashboard/carriers" element={<LegacyWorkspaceRedirect to="/dashboard/book-of-business" />} />
                       <Route path="/dashboard/announcements" element={<LegacyWorkspaceRedirect to="/dashboard/community" />} />
                       <Route path="/dashboard/finances" element={<ProtectedRoute><Finances /></ProtectedRoute>} />
                       <Route path="/dashboard/scripts" element={<ProtectedRoute><Scripts /></ProtectedRoute>} />
                       <Route path="/dashboard/profile" element={<ProtectedRoute><ProducerProfile /></ProtectedRoute>} />
                       <Route path="/dashboard/help" element={<ProtectedRoute><HelpCenter /></ProtectedRoute>} />
                       <Route path="/dashboard/transfers" element={<ProtectedRoute><TransferRequests /></ProtectedRoute>} />
                       <Route path="/dashboard/handbook" element={<ProtectedRoute><AgentHandbook /></ProtectedRoute>} />
                       <Route path="/dashboard/annuity-training" element={<ProtectedRoute><LegacyWorkspaceRedirect to="/dashboard/training/annuities" /></ProtectedRoute>} />
                       <Route path="/dashboard/client-marketing" element={<ProtectedRoute><ClientMarketing /></ProtectedRoute>} />
                       <Route path="/dashboard/calling-cards" element={<ProtectedRoute><CallingCards /></ProtectedRoute>} />
                       <Route path="/dashboard/landing-page" element={<ProtectedRoute><MyLandingPage /></ProtectedRoute>} />
                       <Route path="/dashboard/recruiting-funnels" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                       <Route path="/dashboard/recruiting-tracker" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                       <Route path="/dashboard/needs-analysis" element={<ProtectedRoute><NeedsAnalysis /></ProtectedRoute>} />
                       <Route path="/dashboard/quoter" element={<ProtectedRoute><Quoter /></ProtectedRoute>} />
                       <Route path="/dashboard/team-analytics" element={<LegacyWorkspaceRedirect to="/dashboard/admin" />} />
                       <Route path="/dashboard/awards" element={<ProtectedRoute><DailyAwards /></ProtectedRoute>} />
                       <Route path="/dashboard/hall-of-fame" element={<ProtectedRoute><HallOfFame /></ProtectedRoute>} />
                       <Route path="/hall-of-fame" element={<LegacyWorkspaceRedirect to="/dashboard/hall-of-fame" />} />
                       <Route path="/bot-token" element={<ProtectedRoute requireAdmin><BotToken /></ProtectedRoute>} />
                       <Route path="/dashboard/bot-token" element={<ProtectedRoute requireAdmin><BotToken /></ProtectedRoute>} />
                       <Route path="/dashboard/priority" element={<SamOnlyRoute><OwnerPriority /></SamOnlyRoute>} />
                       <Route path="/dashboard/inbox/instagram" element={<ProtectedRoute requireAdmin><SamOnlyRoute><InstagramInbox /></SamOnlyRoute></ProtectedRoute>} />
                       {/* The alias carried a looser guard than the canonical route (any signed-in user vs
                           admin + manager). An alias never renders the page itself now: one hop to the
                           canonical route, which owns the gate (route board finding 4, 2026-10-28). */}
                       <Route path="/dashboard/instagram-inbox" element={<LegacyWorkspaceRedirect to="/dashboard/inbox/instagram" />} />
                       {/* /today has aliased the Today page since 0ae97ee7. MP-230 pointed it at the
                           old command center when Today was removed; MP-239 restored /dashboard/today
                           but left this alias behind, so it opened the wrong surface until 2026-10-15. */}
                       <Route path="/today" element={<LegacyWorkspaceRedirect to="/dashboard/today" />} />
                       <Route path="/dashboard/recruit" element={<LegacyWorkspaceRedirect to="/dashboard/recruiting" />} />
                       <Route path="/recruit" element={<LegacyWorkspaceRedirect to="/dashboard/recruiting" />} />
                       <Route path="/dashboard/team-chat" element={<ProtectedRoute><TeamChat /></ProtectedRoute>} />
                       <Route path="/team-chat" element={<ProtectedRoute><LegacyWorkspaceRedirect to="/dashboard/team-chat" /></ProtectedRoute>} />
                       <Route path="/dashboard/bulk-deals" element={<ProtectedRoute requireAdmin allowManagers><BulkDeals /></ProtectedRoute>} />
                       <Route path="/bulk-deals" element={<ProtectedRoute requireAdmin allowManagers><LegacyWorkspaceRedirect to="/dashboard/bulk-deals" /></ProtectedRoute>} />
                       {/* AgentLinkSync writes the shared agency cookie (system_settings.agent_link_session_cookie
                           + agent_link_live_agent_id) that every AgentLink pull runs against — admin-only
                           per SAM-REDESIGN-P0-2026-07-25 audit row L65. Matches AgentLinkVault's gate below. */}
                       <Route path="/dashboard/agentlink-sync" element={<ProtectedRoute requireAdmin><AgentLinkSync /></ProtectedRoute>} />
                       <Route path="/dashboard/agent-link-sync" element={<LegacyWorkspaceRedirect to="/dashboard/agentlink-sync" />} />
                       <Route path="/agentlink-sync" element={<ProtectedRoute requireAdmin><LegacyWorkspaceRedirect to="/dashboard/agentlink-sync" /></ProtectedRoute>} />
                       <Route path="/dashboard/agentlink-vault" element={<ProtectedRoute requireAdmin><AgentLinkVault /></ProtectedRoute>} />
                       <Route path="/setup" element={<ProtectedRoute requireAdmin><Setup /></ProtectedRoute>} />
                       <Route path="/dashboard/setup" element={<ProtectedRoute requireAdmin><Setup /></ProtectedRoute>} />
                       <Route path="/dashboard/agent/:id" element={<ProtectedRoute><AgentDetail /></ProtectedRoute>} />
                       <Route path="/dashboard/agents" element={<LegacyWorkspaceRedirect to="/dashboard/team" />} />
                       <Route path="/dashboard/agents/:id" element={<ProtectedRoute><LegacyWorkspaceRedirect to="/dashboard/agent/:id" /></ProtectedRoute>} />
                       <Route path="/dashboard/leaderboard" element={<ProtectedRoute><Leaderboard /></ProtectedRoute>} />
                       <Route path="/leaderboard" element={<ProtectedRoute><LegacyWorkspaceRedirect to="/dashboard/leaderboard" /></ProtectedRoute>} />
                       <Route path="/board" element={<ProtectedRoute><BoardLive /></ProtectedRoute>} />
                       <Route path="/dashboard/rewards" element={<ProtectedRoute><LegacyWorkspaceRedirect to="/dashboard/awards" /></ProtectedRoute>} />
                       <Route path="/rewards" element={<ProtectedRoute><LegacyWorkspaceRedirect to="/dashboard/awards" /></ProtectedRoute>} />
                       <Route path="/dashboard/automation-health" element={<ProtectedRoute requireAdmin><AutomationHealth /></ProtectedRoute>} />
                        {/* /dashboard/hierarchy = Hierarchy (line 473) per Sam's 2026-06-15 directive. Pre-existing TeamHierarchy retired here to kill duplicate-route landmine. */}
                        <Route path="/dashboard/pipeline-simple" element={<AgentPipelineSimple />} />
                         <Route path="/dashboard/instagram-automation" element={<ProtectedRoute requireAdmin><InstagramAutomation /></ProtectedRoute>} />
                           <Route path="/dashboard/hiring-pipeline" element={<ProtectedRoute requireAdmin allowManagers><HiringPipeline /></ProtectedRoute>} />
                          <Route path="/dashboard/admin/board-access" element={<ProtectedRoute requireAdmin><AdminBoardAccess /></ProtectedRoute>} />
                           <Route path="/dashboard/prelicensing" element={<ProtectedRoute><PrelicensingManager /></ProtectedRoute>} />
                           <Route path="/dashboard/agent-management" element={<ProtectedRoute requireAdmin><AgentManagement /></ProtectedRoute>} />
                           <Route path="/dashboard/system-health" element={<ProtectedRoute requireAdmin><SamOnlyRoute><SystemHealth /></SamOnlyRoute></ProtectedRoute>} />
                           <Route path="/dashboard/my-commissions" element={<LegacyWorkspaceRedirect to="/dashboard/finances?tab=commissions" />} />
                           <Route path="/dashboard/my-tasks" element={<ProtectedRoute><MyTasks /></ProtectedRoute>} />
                           <Route path="/dashboard/hiring-routing" element={<ProtectedRoute requireAdmin><HiringManagerAssignments /></ProtectedRoute>} />
                           <Route path="/dashboard/getting-started" element={<ProtectedRoute><GettingStarted /></ProtectedRoute>} />
                           <Route path="/dashboard/inactive-agents" element={<LegacyWorkspaceRedirect to="/dashboard/team-recovery?tab=recovery" />} />
                           <Route path="/dashboard/my-plaques" element={<ProtectedRoute><MyPlaques /></ProtectedRoute>} />
                           <Route path="/dashboard/email-log" element={<ProtectedRoute requireAdmin><EmailDeliveryLog /></ProtectedRoute>} />
                           <Route path="/dashboard/comp-tiers" element={<ProtectedRoute requireAdmin><CompTiersSettings /></ProtectedRoute>} />
                           <Route path="/dashboard/integrations" element={<ProtectedRoute requireAdmin><IntegrationsSettings /></ProtectedRoute>} />
                           <Route path="/dashboard/my-team" element={<LegacyWorkspaceRedirect to="/dashboard/team" />} />
                           <Route path="/dashboard/my-deals" element={<LegacyWorkspaceRedirect to="/dashboard/production" />} />
                           {/* ContentWheel — personal-brand + recruiting Content OS (admin-only). */}
                           <Route path="/admin/contentwheel" element={<ProtectedRoute requireAdmin><ContentWheel /></ProtectedRoute>} />
                           {/* Content Command — unified draft queue + approval command center */}
                           <Route path="/dashboard/admin/content-command" element={<ProtectedRoute requireAdmin><ContentCommand /></ProtectedRoute>} />
                           {/* Conduct: admin issues strikes; agents view their own record. */}
                           <Route path="/dashboard/strikes" element={<ProtectedRoute requireAdmin><AdminStrikes /></ProtectedRoute>} />
                           <Route path="/dashboard/my-strikes" element={<ProtectedRoute><MyStrikes /></ProtectedRoute>} />
                           {/* v9 Wave A complaint #19: charges-audit removed.
                             Redirect kept so old bookmarks land somewhere sane. */}
                           <Route path="/dashboard/charges-audit" element={<LegacyWorkspaceRedirect to="/dashboard" />} />
                           <Route path="/dashboard/admin/charges-audit" element={<LegacyWorkspaceRedirect to="/dashboard" />} />
                           <Route path="/dashboard/lead-payments" element={<ProtectedRoute requireAdmin><LegacyWorkspaceRedirect to="/dashboard/help?tab=desk" /></ProtectedRoute>} />
                           <Route path="/dashboard/old-applicants/managers" element={<ProtectedRoute requireAdmin allowManagers><OldApplicants kind="managers" /></ProtectedRoute>} />
                           <Route path="/dashboard/old-applicants/licensed-recruiters" element={<ProtectedRoute requireAdmin allowManagers><OldApplicants kind="licensedRecruiters" /></ProtectedRoute>} />
                           {/* v9 Wave A complaint #20: conduct command center removed.
                             Strikes still at /dashboard/strikes for the actual use case. */}
                           <Route path="/dashboard/conduct" element={<LegacyWorkspaceRedirect to="/dashboard/strikes" />} />
                           {/* XCEL Solutions daily pre-licensing report viewer */}
                           <Route path="/dashboard/pre-licensing" element={<ProtectedRoute requireAdmin allowManagers><PreLicensing /></ProtectedRoute>} />
                           {/* Book Quality Engine — carrier-direct vs internal recon */}
                           <Route path="/dashboard/book-quality" element={<ProtectedRoute requireAdmin allowManagers><BookReconciliation /></ProtectedRoute>} />
                           <Route path="/dashboard/books" element={<ProtectedRoute requireAdmin allowManagers><BookFlips /></ProtectedRoute>} />
                           <Route path="/dashboard/sold-calls" element={<ProtectedRoute requireAdmin allowManagers><SoldCalls /></ProtectedRoute>} />
                           <Route path="/dashboard/easy-resells" element={<ProtectedRoute requireAdmin allowManagers><EasyResells /></ProtectedRoute>} />
                           <Route path="/dashboard/call-training" element={<ProtectedRoute requireAdmin allowManagers><CallTraining /></ProtectedRoute>} />
                           {/* MP-LEAD-MANAGER: old dialer-only Lead Bundles merged into the unified Lead Manager; URL kept so bookmarks/links still work. */}
                           <Route path="/dashboard/lead-bundles" element={<ProtectedRoute requireAdmin allowManagers><LegacyWorkspaceRedirect to="/dashboard/lead-manager" /></ProtectedRoute>} />
                           <Route path="/dashboard/my-leads" element={<ProtectedRoute><LeadAccessGate><MyLeads /></LeadAccessGate></ProtectedRoute>} />
                           <Route path="/dashboard/lead-manager" element={<ProtectedRoute requireAdmin allowManagers><LeadManager /></ProtectedRoute>} />
                           <Route path="/dashboard/lead-training" element={<ProtectedRoute requireAdmin allowManagers><LeadTraining /></ProtectedRoute>} />
                           <Route path="/dashboard/consumer-import" element={<ProtectedRoute requireAdmin allowManagers><ConsumerLeadImport /></ProtectedRoute>} />
                           {/* Ayro Financial is off the site (Sam, 2026-11-23); an old bookmark lands on the book. */}
                           <Route path="/dashboard/ayro-book" element={<LegacyWorkspaceRedirect to="/dashboard/book-of-business" />} />
                           {/* Social Command Center (MP-308): Sam + Aisha, same gate as Sold Calls (can_view_sold_calls in the RPC). */}
                           <Route path="/dashboard/social-command" element={<ProtectedRoute requireAdmin allowManagers><SocialCommandCenter /></ProtectedRoute>} />
                           {/* Command Center (MP-319): the AI workforce at a glance; the row's owner and Sam may open it. */}
                           <Route path="/dashboard/command-center" element={<ProtectedRoute requireAdmin allowManagers><CommandCenter /></ProtectedRoute>} />
                           <Route path="/dashboard/command-center/:slug" element={<ProtectedRoute requireAdmin allowManagers><CommandCenter /></ProtectedRoute>} />
                           <Route path="/dashboard/admin/book-quality" element={<LegacyWorkspaceRedirect to="/dashboard/book-quality" />} />
                           {/* ReadyMode dialer integration — credentials live in system_settings */}
                           <Route path="/dashboard/readymode" element={<ProtectedRoute requireAdmin><ReadyModeIntegration /></ProtectedRoute>} />
                           <Route path="/dashboard/dialer-commands" element={<ProtectedRoute requireAdmin><SamOnlyRoute><DialerCommands /></SamOnlyRoute></ProtectedRoute>} />
                           {/* Social Media Bot — APEX content engine dashboard */}
                           {/* Brand Command (MP-BRAND-ENGINE): weekly scorecard, funnel, accounts. Admin only. */}
                           {/* Performance bot (MP-PERF-BOT): goal pace, lead yield, downline gaps, policy-number queue. Admin only. */}
                           <Route path="/dashboard/admin/performance-bot" element={<ProtectedRoute requireAdmin><PerformanceBot /></ProtectedRoute>} />
                           <Route path="/dashboard/admin/brand-command" element={<ProtectedRoute requireAdmin><BrandCommand /></ProtectedRoute>} />
                           <Route path="/dashboard/admin/social-media-bot" element={<ProtectedRoute requireAdmin><SamOnlyRoute><SocialMediaCenter /></SamOnlyRoute></ProtectedRoute>} />
                           {/* Telegram Bot — APEX pre-hire + onboarding operating layer */}
                           <Route path="/dashboard/admin/telegram-bot" element={<ProtectedRoute requireAdmin><TelegramBot /></ProtectedRoute>} />
                           {/* Sam HQ — Sam's command surface: today's tasks, week strip, what shipped, leaks, bots */}
                           <Route path="/dashboard/admin/sam" element={<ProtectedRoute requireAdmin><SamOnlyRoute><SamHQ /></SamOnlyRoute></ProtectedRoute>} />
                          <Route path="/dashboard/sam-todo" element={<ProtectedRoute requireAdmin><SamOnlyRoute><SamTodo /></SamOnlyRoute></ProtectedRoute>} />
                           {/* Unclaimed Leads — bulk reassign + per-row claim back to Sam */}
                           <Route path="/dashboard/admin/unclaimed" element={<ProtectedRoute requireAdmin><UnclaimedLeads /></ProtectedRoute>} />
                           {/* Manager Command — 3 tabs (Recruiting / Licensing / Production) for any manager */}
                           <Route path="/dashboard/admin/manager" element={<ProtectedRoute requireAdmin allowManagers><ManagerDashboard /></ProtectedRoute>} />
                           {/* Licensing Tracker — 8-stage kanban + stalled-SLA pane */}
                           <Route path="/dashboard/admin/licensing" element={<ProtectedRoute requireAdmin allowManagers><LicensingTracker /></ProtectedRoute>} />
                           {/* Commission Recovery — ghost AP stays out of real AP until policy data is recovered */}
                           <Route path="/dashboard/admin/commission-recovery" element={<ProtectedRoute requireAdmin><CommissionRecovery /></ProtectedRoute>} />
                  </Route>
                </Route>

                {/* Legacy redirect — outside QueryShell (no useQuery) */}
                <Route path="/log-numbers" element={<LegacyWorkspaceRedirect to="/apex-daily-numbers" />} />

                {/* Catch-all — outside QueryShell (NotFound is static) */}
                <Route path="*" element={<NotFound />} />
              </Routes>
            </Suspense>
          </BrowserRouter>
          </ConfirmProvider>
      </SidebarProvider>
    </AuthProvider>
    </MotionConfig>
  </ErrorBoundary>
);

export default App;
