import { Component, ErrorInfo, ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  canRecoverFromChunkError, forceRecoveryReload, isChunkLoadError, isChunkRecoveryReloading, recoverFromChunkError,
} from "@/lib/chunkRecovery";
import { deploymentRefreshBlocked } from "@/lib/deploymentRefresh";

interface Props {
  children: ReactNode;
  name?: string;
  /** When this changes (the page's path), a failed page is cleared and the next one gets a fresh try. */
  resetKey?: string;
}

interface State {
  hasError: boolean;
  retryCount: number;
  error: Error | null;
  /** A site update removed a page this tab still points at, and the tab is reloading itself to fix it. */
  autoReload: boolean;
}

const MAX_RETRIES = 2;

/**
 * Section-level error boundary with auto-retry.
 * Wraps individual sections so one crash doesn't take down the whole page.
 */
export class ComponentErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    retryCount: 0,
    error: null,
    autoReload: false,
  };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    // Read-only: componentDidCatch starts the reload; this only picks which notice shows.
    const autoReload = isChunkLoadError(error) && (canRecoverFromChunkError() || isChunkRecoveryReloading());
    return { hasError: true, error, autoReload };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(`[ComponentErrorBoundary:${this.props.name || "unknown"}]`, error, errorInfo);

    // Fire-and-forget error log to database. Stale-chunk rows carry the same tags as the root ErrorBoundary,
    // so error_logs can tell a self-healing update from a real crash.
    const chunk = isChunkLoadError(error);
    this.logErrorToDb(error, errorInfo, chunk ? (this.state.autoReload ? "[chunk-recovering] " : "[chunk-cooldown] ") : "");

    // React keeps a failed page download failed, so a retry cannot fix it. Ask for the new version instead.
    if (isChunkLoadError(error)) {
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
      }, 500 * (this.state.retryCount + 1)); // backoff: 500ms, 1000ms
    }
  }

  public componentDidUpdate(prev: Props) {
    if (this.state.hasError && prev.resetKey !== this.props.resetKey) this.handleRetry();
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
      // Silent — never block UI
    }
  }

  private handleRetry = () => {
    this.setState({ hasError: false, error: null, retryCount: 0, autoReload: false });
  };

  public render() {
    if (this.state.hasError) {
      const updated = isChunkLoadError(this.state.error);
      // Show nothing while a retry is due. Rendering the children here threw again inside this boundary, so React
      // passed the error up and the root boundary replaced the whole app: no section was ever contained.
      if (!updated && this.state.retryCount < MAX_RETRIES) return null;
      if (updated) {
        // 2026-12-19: this used to be a red alert card whose Reload was window.location.reload(), which the service
        // worker answered from the same stale page. A site update is not an error: say what is happening, and make
        // the button do the full recovery (clear the old worker, open a marked copy that reaches the network).
        const held = deploymentRefreshBlocked();
        const loading = this.state.autoReload && !held;
        return (
          <div className="flex flex-col items-center justify-center p-6 text-center gap-3 min-h-[120px]" role="status" aria-live="polite">
            <RefreshCw
              className={`w-5 h-5 text-primary${loading ? " animate-spin motion-reduce:animate-none" : ""}`}
              aria-hidden="true"
            />
            <p className="text-sm text-muted-foreground">
              {!this.state.autoReload
                ? "A newer version is ready. Load it to open this page."
                : held
                  ? "This page was updated. It opens when your call or save ends."
                  : "Loading the latest version"}
            </p>
            <Button size="sm" variant="outline" onClick={() => { void forceRecoveryReload(); }}>
              {this.state.autoReload ? "Reload now" : "Load latest version"}
            </Button>
          </div>
        );
      }
      return (
        <div className="flex flex-col items-center justify-center p-6 text-center gap-3 min-h-[120px]">
          <div className="w-10 h-10 rounded-full bg-muted flex items-center justify-center">
            <AlertTriangle className="w-5 h-5 text-muted-foreground" aria-hidden="true" />
          </div>
          <p className="text-sm text-muted-foreground">This section did not load.</p>
          <Button size="sm" variant="outline" onClick={this.handleRetry} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" />
            Try again
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}
