import { Component, ErrorInfo, ReactNode } from "react";
import { AlertTriangle, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { canRecoverFromChunkError, isChunkLoadError, isChunkRecoveryReloading, recoverFromChunkError } from "@/lib/chunkRecovery";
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
  /** A page removed by a site update that this tab is already reloading to fix. */
  recovering: boolean;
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
    recovering: false,
  };

  public static getDerivedStateFromError(error: Error): Partial<State> {
    // Read-only checks, as in ErrorBoundary: componentDidCatch starts the reload; this only picks what shows.
    const recovering = isChunkLoadError(error) && (canRecoverFromChunkError() || isChunkRecoveryReloading());
    return { hasError: true, error, recovering };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error(`[ComponentErrorBoundary:${this.props.name || "unknown"}]`, error, errorInfo);

    // Same tags as ErrorBoundary, so a tab that reloaded itself is not counted as a crash someone was stuck on.
    const chunk = isChunkLoadError(error);
    const recovering = chunk && (canRecoverFromChunkError() || isChunkRecoveryReloading());
    this.logErrorToDb(error, errorInfo, chunk ? (recovering ? "[chunk-recovering] " : "[chunk-crash] ") : "");

    // React keeps a failed page download failed, so a retry cannot fix it. Ask for the new version instead.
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
    this.setState({ hasError: false, error: null, retryCount: 0, recovering: false });
  };

  public render() {
    if (this.state.hasError) {
      const updated = isChunkLoadError(this.state.error);
      // Show nothing while a retry is due. Rendering the children here threw again inside this boundary, so React
      // passed the error up and the root boundary replaced the whole app: no section was ever contained.
      if (!updated && this.state.retryCount < MAX_RETRIES) return null;
      // The reload is on its way and takes a few seconds: no warning, but keep the button in case it stalls.
      if (updated && this.state.recovering && !deploymentRefreshBlocked()) {
        return (
          <div className="flex flex-col items-center justify-center p-6 text-center gap-3 min-h-[120px]" role="status" aria-live="polite">
            <RefreshCw className="w-5 h-5 animate-spin text-primary motion-reduce:animate-none" aria-hidden="true" />
            <p className="text-sm text-muted-foreground">Loading the latest version</p>
            <Button size="sm" variant="outline" onClick={() => window.location.reload()}>Reload now</Button>
          </div>
        );
      }
      return (
        <div className="flex flex-col items-center justify-center p-6 text-center gap-3 min-h-[120px]">
          <div className="w-10 h-10 rounded-full bg-destructive/10 flex items-center justify-center">
            <AlertTriangle className="w-5 h-5 text-destructive" />
          </div>
          <p className="text-sm text-muted-foreground">
            {!updated
              ? "This section encountered an error"
              : deploymentRefreshBlocked()
                ? "This page was updated. Finish your call or save first, then reload."
                : "This page was updated. Reload to open it."}
          </p>
          <Button size="sm" variant="outline" onClick={updated ? () => window.location.reload() : this.handleRetry} className="gap-1.5">
            <RefreshCw className="w-3.5 h-3.5" />
            {updated ? "Reload" : "Retry"}
          </Button>
        </div>
      );
    }

    return this.props.children;
  }
}
