import { ReactNode, useState, useEffect, useLayoutEffect, useRef, memo, lazy, Suspense } from "react";
import { Menu, Search } from "lucide-react";
import { Link, useLocation } from "react-router-dom";
import { GalaxyLogo } from "./GalaxyLogo";
import { TopBar } from "./TopBar";
import { NotificationBell } from "./NotificationBell";
import { agentCloudBreadcrumb } from "./agentCloudNavigation";
import { AmbientBubbles } from "./AmbientBubbles";
import { CompetitionNav } from "@/components/competition/CompetitionNav";
import "@/styles/galaxy-competition.css";
import { ScrollProgress } from "./ScrollProgress";
import { PhonePromptBanner } from "@/components/dashboard/PhonePromptBanner";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { useSidebarState } from "@/hooks/useSidebarState";
import { useIsDesktop } from "@/hooks/useIsDesktop";
import { useNavigationGuard } from "@/hooks/useNavigationGuard";
import { cn } from "@/lib/utils";
import { useBrand } from "@/hooks/useBrand";
import { useUIStore } from "@/shared/store/uiStore";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { MobileBottomNav } from "./MobileBottomNav";
import { SoundToggle } from "@/components/ui/delight/SoundToggle";
import { DecemberWorkspaceDate } from "./DecemberWorkspaceDate";
import { DemoNumberEditorButton } from "@/components/demo/ProductionDemoProvider";
import "@/styles/galaxy-workspace.css";
import "@/styles/workspace-motion.css";
import "@/styles/galaxy-money-theme.css";

const GlobalSidebar = lazy(() =>
  import("./GlobalSidebar").then((m) => ({ default: m.GlobalSidebar })),
);

interface SidebarLayoutProps {
  children: ReactNode;
  showPhoneBanner?: boolean;
}

// Memoized page content wrapper to prevent unnecessary re-renders
const PageContent = memo(({ children, showPhoneBanner }: { children: ReactNode; showPhoneBanner: boolean }) => (
  <>
    {showPhoneBanner && <PhonePromptBanner />}
    <div className="apex-page-slot min-w-0">{children}</div>
  </>
));

export function SidebarLayout({ children, showPhoneBanner = true }: SidebarLayoutProps) {
  const brand = useBrand();
  const { isOpen, isFullscreen, toggleSidebar, toggleFullscreen, sidebarWidth } = useSidebarState();
  const location = useLocation();
  const prevPathRef = useRef(location.pathname);
  const isDesktop = useIsDesktop();
  const crumbs = agentCloudBreadcrumb(location.pathname, location.search);
  const workspaceLabel = location.pathname === "/dashboard" ? brand.legalName : crumbs.at(-1) ?? brand.shortName;
  const sectionLabel = crumbs.length > 1 ? crumbs[0] : null;

  // Navigation guard: cleans up stuck overlays on route change
  useNavigationGuard();

  // Galaxy black (Sam 2026-12-08): red brand, green money, no grey. On <html> so portaled dialogs, menus and
  // toasts match; removed on the way out so public pages keep their own look.
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.add("galaxy-money");
    return () => root.classList.remove("galaxy-money");
  }, []);

  // Fine print is cut to two lines in the workspace (galaxy-money-theme.css, "fine print cut to two lines");
  // a tap on a cut paragraph opens it in full.
  useEffect(() => {
    const open = (event: MouseEvent) => {
      const target = event.target as Element | null;
      const p = target?.closest?.(".galaxy-workspace p.text-muted-foreground");
      if (!(p instanceof HTMLElement) || p.dataset.open !== undefined || target?.closest("a, button, input, select, textarea, label")) return;
      if (p.scrollHeight > p.clientHeight + 1) p.dataset.open = "";
    };
    document.addEventListener("click", open);
    return () => document.removeEventListener("click", open);
  }, []);

  // Mobile sidebar state (separate from desktop collapse)
  const [mobileOpen, setMobileOpen] = useState(false);

  // Close the mobile sheet after navigation or when the desktop sidebar takes over.
  useEffect(() => {
    if (isDesktop || prevPathRef.current !== location.pathname) {
      setMobileOpen(false);
      prevPathRef.current = location.pathname;
    }
  }, [isDesktop, location.pathname]);

  // Calculate margin for main content - ONLY on desktop
  const marginLeft = isDesktop ? (isFullscreen ? 0 : sidebarWidth) : 0;

  return (
    <div className="apex-app-shell agentcloud-parity galaxy-workspace min-h-dvh relative bg-background">
      {/* Skip link — keyboard users otherwise have to tab through the entire
          sidebar nav on every single route change before reaching content.
          Visually hidden until focused, then pinned top-left above the sidebar. */}
      {/* Inside its own landmark so no page content sits outside a region (axe "region"). */}
      <nav aria-label="Skip links">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:rounded-md focus:bg-background focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-foreground focus:shadow-lg focus:outline focus:outline-2 focus:outline-offset-2 focus:outline-primary"
        >
          Skip to main content
        </a>
      </nav>

      <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
        <header className="galaxy-topbar fixed inset-x-0 top-0 z-50 border-b border-border bg-background lg:hidden">
          <div className="flex h-[calc(60px+env(safe-area-inset-top,0px))] items-center gap-2 px-3 pt-[env(safe-area-inset-top)]">
            <Link to="/dashboard" aria-label="Dashboard home" className="grid h-11 w-11 shrink-0 place-items-center rounded-lg hover:bg-accent">
              <GalaxyLogo markOnly alt="" className="size-10 rounded-lg object-contain" />
            </Link>
            <nav aria-label="Current page" className="min-w-0 flex-1 leading-tight">
              {sectionLabel && <span className="block truncate text-[13px] text-muted-foreground">{sectionLabel}</span>}
              <span aria-current="page" title={workspaceLabel} className="block truncate text-base font-semibold tracking-tight text-foreground">{workspaceLabel}</span>
            </nav>
            <div className="flex shrink-0 items-center">
              <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Search people and pages" onClick={() => useUIStore.getState().setCommandPaletteOpen(true)}>
                <Search className="h-5 w-5" aria-hidden />
              </Button>
              {!isDesktop && <NotificationBell className="h-11 w-11 text-muted-foreground [&>svg]:h-5 [&>svg]:w-5" />}
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="h-11 w-11" aria-label="Menu">
                  <Menu className="h-5 w-5" aria-hidden />
                </Button>
              </SheetTrigger>
            </div>
          </div>
        </header>

        <SheetContent side="left" aria-describedby={undefined}
          className="h-dvh w-[min(90vw,320px)] overflow-hidden p-0 sm:max-w-[320px] lg:hidden [&>button]:z-20">
          <SheetTitle className="sr-only">Navigation and quick actions</SheetTitle>
          <ErrorBoundary silent>
          <Suspense fallback={<span role="status" className="p-3">Loading menu…</span>}>
            <GlobalSidebar
              mobile
              isOpen
              onToggle={() => setMobileOpen(false)}
              isFullscreen={false}
              onFullscreenToggle={() => {}}
              mobileControls={<>
                <SoundToggle />
                <DemoNumberEditorButton compact />
              </>}
            />
          </Suspense>
          </ErrorBoundary>
        </SheetContent>
      </Sheet>

      {isDesktop && (
        <ErrorBoundary silent>
        <Suspense fallback={null}>
          <GlobalSidebar
            isOpen={isOpen}
            onToggle={toggleSidebar}
            isFullscreen={isFullscreen}
            onFullscreenToggle={toggleFullscreen}
          />
        </Suspense>
        </ErrorBoundary>
      )}

      {/* Main Content - CSS transitions only, no framer-motion */}
      <ScrollProgress />
      <main
        id="main-content"
        tabIndex={-1}
        className={cn(
          // Reserve the fixed 60px mobile header and the device safe area.
          "apex-main-canvas min-h-dvh pb-[calc(5rem+env(safe-area-inset-bottom,0px))] pt-[calc(3.75rem+env(safe-area-inset-top,0px))] lg:pb-0 lg:pt-0 lg:motion-safe:transition-[margin-left] lg:motion-safe:duration-150"
        )}
        style={{ marginLeft: isDesktop ? `${marginLeft}px` : 0 }}
      >
        <AmbientBubbles />
        {isDesktop && <TopBar />}
        <div className="apex-content-frame px-3 py-3 sm:p-4 lg:p-5">
          {location.pathname !== "/dashboard/lead-manager" && <>
            <DecemberWorkspaceDate />
            <CompetitionNav />
          </>}
          <PageContent showPhoneBanner={showPhoneBanner}>
            {children}
          </PageContent>
        </div>
      </main>
      <MobileBottomNav />
    </div>
  );
}
