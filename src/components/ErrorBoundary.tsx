import { Component, ErrorInfo, ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { rememberError } from "@/lib/bugReportContext";
import {
  canRecoverFromChunkError, forceRecoveryReload, isChunkLoadError, isChunkRecoveryReloading, recoverFromChunkError,
} from "@/lib/chunkRecovery";
// wave-18 (2026-06-04): replaced shadcn <Button> with native <button>. Button
// imports @radix-ui/react-slot for asChild — that single edge dragged the
// entire vendor-radix slice (TooltipProvider, popper transitive graph, etc.)
// onto every cold landing visit because ErrorBoundary is the App.tsx root wrap.
// The error UI fires <1/1000 sessions; styling stays Tailwind-only.

interface Props {
  children?: ReactNode;
  fallback?: ReactNode;
  onReload?: () => void;
  /** For a background widget: on failure show nothing, so the page (and a live dialer line) carries on. */
  silent?: boolean;
  /** When this changes (the page's path), a failed page is cleared and the next one gets a fresh try. */
  resetKey?: string;
}

interface State {
  hasError: boolean;
  error: Error | null;
  retryCount: number;
  /** A stale-chunk error (a site update removed a page this tab still points at): never "went wrong". */
  recovering: boolean;
  /** This tab is reloading itself to fix it. False inside the 2-minute cooldown, where only a press reloads. */
  autoReload: boolean;
}

const MAX_RETRIES = 2;

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
    retryCount: 0,
    recovering: false,
    autoReload: false,
  };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    // Read-only checks: componentDidCatch starts the reload; this only picks which screen shows.
    // 2026-12-19: a chunk error inside the cooldown used to fall through to "Something went wrong. We
    // encountered an unexpected error." (14 rows, 5 people, after a recovery reload). It is still a site
    // update, so it gets the update screen; only the action changes (a press instead of an automatic reload).
    const recovering = isChunkLoadError(error);
    const autoReload = recovering && (canRecoverFromChunkError() || isChunkRecoveryReloading());
    return { hasError: true, error, recovering, autoReload };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("ErrorBoundary caught an error:", error, errorInfo);

    // A stale-chunk error is logged either way, but tagged by what the person
    // actually saw: "[chunk-recovering]" means this tab reloaded itself and
    // showed the loading screen; "[chunk-cooldown]" means the 2-minute recovery
    // cooldown refused a second automatic reload and "A newer version is ready"
    // with a Load latest version button was shown. Before 2026-12-19 that second
    // case showed "Something went wrong" and was tagged "[chunk-crash]".
    // Untagged, 406 rows over 2026-12-05..19 read as 406 crashes when 104 were.
    const chunk = isChunkLoadError(error);
    const autoReload = chunk && (canRecoverFromChunkError() || isChunkRecoveryReloading());

    // Fire-and-forget error logging
    this.logErrorToDb(error, errorInfo, chunk ? (autoReload ? "[chunk-recovering] " : "[chunk-cooldown] ") : "");
    // Kept for the bug report form, which attaches it so the person never has to describe it.
    rememberError(error.message);

    // A normal React retry cannot repair a route chunk whose old content hash
    // disappeared during a deployment. The global recovery clears the stale
    // PWA shell and reloads once, preserving the current route and auth state.
    if (chunk) {
      void recoverFromChunkError(error);
      return;
    }

    // Auto-retry up to MAX_RETRIES
    if (this.state.retryCount < MAX_RETRIES) {
      setTimeout(() => {
        this.setState((prev) => ({
          hasError: false,
          error: null,
          retryCount: prev.retryCount + 1,
        }));
      }, 500 * (this.state.retryCount + 1));
    }
  }

  public componentDidUpdate(prev: Props) {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, error: null, retryCount: 0, recovering: false, autoReload: false });
    }
  }

  private async logErrorToDb(error: Error, errorInfo: ErrorInfo, tag = "") {
    try {
      const { supabase } = await import("@/integrations/supabase/client");
      const { data: { user } } = await supabase.auth.getUser();
      await supabase.from("error_logs" as any).insert({
        user_id: user?.id || null,
        error_message: `${tag}${error.message || "Unknown error"}`.slice(0, 2000),
        component_stack: errorInfo.componentStack?.slice(0, 4000) || null,
        url: window.location.href,
      });
    } catch { // empty-catch-allow:error-boundary-report
      // Silent
    }
  }

  // A plain window.location.reload() was answered by the service worker from the same stale page, so the
  // button looped. forceRecoveryReload clears the worker and opens a marked copy the worker leaves to the network.
  private handleReload = () => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    void forceRecoveryReload();
  };

  private handleGoHome = () => {
    window.location.href = "/";
  };

  public render() {
    if (this.state.hasError) {
      if (this.props.silent) return null;
      if (this.state.recovering && !this.state.autoReload) {
        return (
          <div className="min-h-[50vh] bg-background flex items-center justify-center p-4">
            <div className="max-w-md w-full text-center space-y-4" role="status" aria-live="polite">
              <RefreshCw className="mx-auto h-8 w-8 text-primary" aria-hidden="true" />
              <h1 className="text-xl font-semibold text-foreground">A newer version is ready</h1>
              <p className="text-muted-foreground">Load it to open this page on the latest version.</p>
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex h-10 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Load latest version
              </button>
            </div>
          </div>
        );
      }
      if (this.state.recovering) {
        return (
          <div className="min-h-[50vh] bg-background flex items-center justify-center p-4">
            <div className="max-w-md w-full text-center space-y-4" role="status" aria-live="polite">
              <RefreshCw className="mx-auto h-8 w-8 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
              <h1 className="text-xl font-semibold text-foreground">Loading the latest version</h1>
              <p className="text-muted-foreground">The app will reload when your dialer session or any active save ends.</p>
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex h-10 items-center justify-center rounded-md border border-border px-4 text-sm font-medium text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Reload now
              </button>
            </div>
          </div>
        );
      }
      if (this.props.fallback) {
        return this.props.fallback;
      }

      return (
        <div className="min-h-screen bg-background flex items-center justify-center p-4">
          <div className="max-w-md w-full text-center space-y-6">
            <div className="mx-auto w-16 h-16 bg-destructive/10 rounded-full flex items-center justify-center">
              <AlertTriangle className="w-8 h-8 text-destructive" />
            </div>
            
            <div className="space-y-2">
              <h1 className="text-2xl font-bold text-foreground">
                Something went wrong
              </h1>
              <p className="text-muted-foreground">
                We encountered an unexpected error. Please try refreshing the page.
              </p>
            </div>

            {import.meta.env.DEV && this.state.error && (
              <div className="bg-muted/50 rounded-lg p-4 text-left">
                <p className="text-sm font-mono text-destructive break-all">
                  {this.state.error.message}
                </p>
              </div>
            )}

            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <button
                type="button"
                onClick={this.handleReload}
                className="inline-flex items-center justify-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground shadow hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring transition-colors"
              >
                <RefreshCw className="w-4 h-4" />
                Refresh Page
              </button>
              <button
                type="button"
                onClick={this.handleGoHome}
                className="inline-flex items-center justify-center rounded-md border border-input bg-background px-4 py-2 text-sm font-medium shadow-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring transition-colors"
              >
                Go to Home
              </button>
            </div>

            <p className="text-xs text-muted-foreground">
              Galaxy Financial • Still broken?{" "}
              {/* internal-nav-href-allow:crash-screen-needs-a-fresh-load — the tree above has crashed and this boundary sits outside the router */}
              <a className="font-medium text-foreground underline underline-offset-2" href="/dashboard/help?tab=desk&topic=bug">Report this problem</a>
            </p>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
