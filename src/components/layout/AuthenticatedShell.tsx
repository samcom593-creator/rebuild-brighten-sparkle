import { Suspense, lazy, useEffect, useLayoutEffect, useState } from "react";
import { APEX_BRAND } from "@/config/brand";
import { Outlet, useLocation, useMatch } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { SessionClockBanner } from "@/components/SessionClockBanner";
import { SidebarLayout } from "./SidebarLayout";
import { PushNotificationPrompt } from "./PushNotificationPrompt";
import { ProtectedRoute } from "@/components/ProtectedRoute";
import { ComponentErrorBoundary } from "@/components/ComponentErrorBoundary";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { CommandPalette } from "@/components/command/CommandPalette";
import { CelebrationProvider } from "@/components/celebrations/CelebrationProvider";
// MP-HIRE-CELEBRATION: the hire stream is a SIBLING of the deal stream, not a
// child of CelebrationProvider. The deal suite pins that provider's exact
// channel/read/removeChannel counts; mounting the hire stream inside it changed
// them (and its agents reads) and turned Verify core red on a2327d37.
import { HireCelebrationProvider } from "@/components/celebrations/HireCelebrationProvider";
import { ShareCelebrationProvider } from "@/components/celebrations/ShareCelebrationProvider";
import { ProductionDemoProvider } from "@/components/demo/ProductionDemoProvider";
import { RequireProfilePicture } from "@/components/profile/RequireProfilePicture";
import { AgentCloudSetupChecklist } from "@/components/layout/AgentCloudSetupChecklist";
import { OfflineSyncStatus } from "@/components/layout/OfflineSyncStatus";
// WAVE C1 · AskApex AI assistant docked bottom-right on every dashboard route.
// Lazy to keep landing chunk clean.
const PriorityBanner = lazy(() => import("@/pages/OwnerPriority").then(m => ({ default: m.PriorityBanner })));
const DailyProductionSpotlight = lazy(() => import("@/components/celebrations/DailyProductionSpotlight").then(module => ({ default: module.DailyProductionSpotlight })));
const DailyCloserIntro = lazy(() => import("@/components/celebrations/DailyCloserIntro"));
const HypeBar = lazy(() => import("@/components/celebrations/HypeBar"));
const MorningCheckin = lazy(() => import("@/components/celebrations/MorningCheckin"));
const WeeklyWinnerWelcome = lazy(() => import("@/components/celebrations/WeeklyWinnerWelcome"));
const AskApex = lazy(() => import("@/components/ai/AskApex").then((m) => ({ default: m.AskApex })));
// wave-18 (2026-06-04): TooltipProvider lives here, not in App.tsx. Every
// dashboard component that mounts a <Tooltip> is rendered under this shell,
// so context is in scope. Landing routes never mount tooltips — moving the
// provider out of App eliminates the only eager static-import edge to
// vendor-radix's tooltip slice on cold landing.
import { TooltipProvider } from "@/components/ui/tooltip";
// wave-31 (2026-07-11): ConfirmProvider mounts the shared Radix AlertDialog
// so every dashboard callsite can `await confirm({...})` instead of calling
// native window.confirm(). Native confirm is a hostile UX on mobile Safari
// (Sam's daily driver) — freezes the tab, no keyboard focus, silently
// swallowable by extensions. See check-blocking-modal.mjs wave-23 guard.
import { ConfirmProvider } from "@/hooks/useConfirm";
// perf/site-wide-optimization (2026-08-06): the two global
// `@media (prefers-reduced-motion: reduce)` blocks in src/index.css only
// neutralise CSS animations/transitions. framer-motion animates via inline
// transform/opacity driven by rAF, so those blocks never touched it — and
// framer-motion is imported by 117 files across the dashboard. Result: users
// who asked their OS for reduced motion still got every slide, spring and
// stagger at full amplitude. MotionConfig reducedMotion="user" makes the whole
// subtree honour the OS setting (transform/layout animations are dropped,
// opacity/colour crossfades are kept, which is the accessible behaviour).
// Mounted HERE and not in App.tsx on purpose: App.tsx is the cold-landing
// critical path and the landing tree deliberately contains no framer-motion
// (verified: only ApplicationConfirmationV2, itself lazy). Importing it at the
// App root would drag the ~117 KB raw / ~39 KB gz framer-motion chunk onto
// first paint and undo the wave-39/46/51 landing work. AuthenticatedShell is
// already lazy and every route under it pulls framer-motion anyway.
import { MotionConfig } from "framer-motion";
// 2026-10-28 colour, motion and sound layer. Imported here, inside the lazy shell, so the
// public landing routes never download it and the landing CSS ceiling is untouched.
import "@/styles/delight.css";

function InnerPageLoader() {
  return <PageSkeleton />;
}

function StartupProductionSpotlight() {
  const practicing = useMatch("/dashboard/call-lab/*");
  const [ready, setReady] = useState(false);
  useEffect(() => {
    // Let the destination page and its critical requests start before the
    // once-a-day recap downloads and fetches its own data.
    const timer = window.setTimeout(() => setReady(true), 600);
    return () => window.clearTimeout(timer);
  }, []);
  if (!ready || practicing) return null;

  return (
    <ComponentErrorBoundary name="daily-production-spotlight">
      <Suspense fallback={null}>
        <DailyProductionSpotlight fallback={<DailyCloserIntro />} />
      </Suspense>
    </ComponentErrorBoundary>
  );
}

/**
 * Authenticated shell that wraps all protected routes.
 * - Mounts the sidebar ONCE at the route level
 * - Uses <Outlet /> to render child routes
 * - Inner Suspense prevents full-page flash on tab switch
 * - ScheduleBar shows upcoming items at the top
 * - ComponentErrorBoundary prevents section crashes from taking down the page
 */
function useRetryReadsAfterSessionRefresh() {
  const queryClient = useQueryClient();
  useEffect(() => {
    let retry: ReturnType<typeof setTimeout> | undefined;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") clearTimeout(retry);
      if (event !== "TOKEN_REFRESHED" || !session) return;
      // The SDK owns renewal. Retry active failed reads once the new token is
      // available, outside the auth callback's lock.
      clearTimeout(retry);
      retry = setTimeout(() => void queryClient.refetchQueries({
        type: "active",
        predicate: query => query.state.status === "error" || query.state.fetchFailureCount > 0,
      }, { cancelRefetch: false }), 0);
    });
    return () => {
      clearTimeout(retry);
      subscription.unsubscribe();
    };
  }, [queryClient]);
}

export function AuthenticatedShell() {
  const profile = useMatch("/dashboard/profile");
  const { pathname } = useLocation();
  useRetryReadsAfterSessionRefresh();
  // Default tab title for every signed-in page. Without it, any /dashboard/*
  // page that doesn't call usePageTitle kept index.html's public recruiting
  // title ("Galaxy Financial — Start Your Career in Insurance Sales").
  // Layout effects all run before passive ones, so a page's own
  // usePageTitle (useEffect) still wins and restores to this on unmount.
  useLayoutEffect(() => {
    const previous = document.title;
    document.title = APEX_BRAND.productName;
    return () => {
      document.title = previous;
    };
  }, []);
  return (
    <ProtectedRoute>
      <MotionConfig reducedMotion="user">
        <TooltipProvider>
        <ConfirmProvider>
          <ProductionDemoProvider>
          <SidebarLayout showPhoneBanner={true}>
            <ComponentErrorBoundary name="hype-bar"><Suspense fallback={null}><HypeBar /></Suspense></ComponentErrorBoundary>
            <SessionClockBanner />
            <ErrorBoundary silent><Suspense fallback={null}><PriorityBanner /></Suspense></ErrorBoundary>
            <OfflineSyncStatus />
            <CelebrationProvider />
            <HireCelebrationProvider />
            <ShareCelebrationProvider />
            <CommandPalette />
            <PushNotificationPrompt />
            {profile && <RequireProfilePicture />}
            <AgentCloudSetupChecklist />
            <ComponentErrorBoundary name="page-content" resetKey={pathname}>
              <Suspense fallback={<InnerPageLoader />}>
                <Outlet />
              </Suspense>
            </ComponentErrorBoundary>
            <StartupProductionSpotlight />
            <ComponentErrorBoundary name="morning-checkin"><Suspense fallback={null}><MorningCheckin /></Suspense></ComponentErrorBoundary>
            <ComponentErrorBoundary name="weekly-winner"><Suspense fallback={null}><WeeklyWinnerWelcome /></Suspense></ComponentErrorBoundary>
            <ErrorBoundary silent>
              <Suspense fallback={null}>
                <AskApex />
              </Suspense>
            </ErrorBoundary>
          </SidebarLayout>
          </ProductionDemoProvider>
        </ConfirmProvider>
        </TooltipProvider>
      </MotionConfig>
    </ProtectedRoute>
  );
}
