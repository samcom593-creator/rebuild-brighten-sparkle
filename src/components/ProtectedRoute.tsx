import { Fragment, lazy, Suspense, useEffect, useRef, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useAuth } from "@/hooks/useAuth";
import { Button } from "@/components/ui/button";
import { PageSkeleton } from "@/components/ui/page-skeleton";
import { AccessDeniedPanel } from "@/components/AccessDeniedPanel";
import { describeAccessRequirement, safeHomeHref } from "@/lib/accessRequirement";

const SignInCodeGate = lazy(() => import("@/components/auth/SignInCodeGate").then(m => ({ default: m.SignInCodeGate })));
const ApplicantHome = lazy(() => import("@/components/onboarding/ApplicantHome").then(m => ({ default: m.ApplicantHome })));

interface ProtectedRouteProps {
  children: React.ReactNode;
  requireAdmin?: boolean;
  /**
   * If true and the page is requireAdmin, also let managers through.
   * Pages opt in when they handle the manager-scoped data view themselves
   * (e.g. HiringPipeline filters to the manager's downline). RLS still
   * enforces row-level access on the server.
   */
  allowManagers?: boolean;
  /**
   * If true and the page is requireAdmin, also let users with agents.is_presenting
   * through. Used for active seminar presenters who need candidate visibility
   * without granting broader manager/admin access.
   */
  allowPresenters?: boolean;
  /**
   * Extra roles allowed through a requireAdmin gate (e.g. ["va_manager"]).
   * Lets operator/VA roles reach their own pages without being admin/manager.
   */
  allowRoles?: string[];
}

export function ProtectedRoute({
  children,
  requireAdmin = false,
  allowManagers = false,
  allowPresenters = false,
  allowRoles,
}: ProtectedRouteProps) {
  const { user, isLoading, isAdmin, isManager, isVaManager, hasRole, rolesUnavailable, retryRoles, workspacePending, signOut, signInCode, updateSignInCode, completeSignInCode } = useAuth();
  const location = useLocation();
  const [isPresenter, setIsPresenter] = useState(false);
  const [presenterLoading, setPresenterLoading] = useState(false);
  const [presenterCheckedUserId, setPresenterCheckedUserId] = useState<string | null>(null);
  // A same-account refresh keeps the current page mounted. A different account
  // must resolve its own roles before any private child can mount.
  const authResolution = useRef<{ userId: string | null; resolved: boolean }>({ userId: null, resolved: false });
  const userId = user?.id ?? null;
  if (authResolution.current.userId !== userId) {
    authResolution.current = { userId, resolved: false };
  }
  if (!isLoading) authResolution.current.resolved = true;
  const authCheckPending = isLoading && (!user || !authResolution.current.resolved);

  const roleAllowed = (allowRoles ?? []).some((r) =>
    hasRole(r as "admin" | "manager" | "agent" | "va_manager" | "va" | "recruiter"),
  );

  useEffect(() => {
    let cancelled = false;

    if (authCheckPending || rolesUnavailable || !requireAdmin || !allowPresenters || !user || isAdmin || (allowManagers && isManager) || roleAllowed) {
      setIsPresenter(false);
      setPresenterLoading(false);
      setPresenterCheckedUserId(null);
      return () => {
        cancelled = true;
      };
    }

    setPresenterLoading(true);
    setPresenterCheckedUserId(null);
    (async () => {
      try {
        const { supabase } = await import("@/integrations/supabase/client");
        const { data } = await supabase
          .from("agents")
          .select("is_presenting")
          .eq("user_id", user.id)
          .eq("is_presenting", true)
          .limit(1);
        if (!cancelled) {
          setIsPresenter(Boolean(data?.length));
          setPresenterCheckedUserId(user.id);
        }
      } catch {
        if (!cancelled) {
          setIsPresenter(false);
          setPresenterCheckedUserId(user.id);
        }
      } finally {
        if (!cancelled) setPresenterLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [allowManagers, allowPresenters, authCheckPending, isAdmin, isManager, requireAdmin, roleAllowed, rolesUnavailable, user?.id]);

  const needsPresenterCheck =
    !rolesUnavailable && requireAdmin && allowPresenters && !!user && !isAdmin && !(allowManagers && isManager) && !roleAllowed;
  const presenterCheckPending = needsPresenterCheck && (presenterLoading || presenterCheckedUserId !== user.id);

  const pendingAccess = authCheckPending || presenterCheckPending;
  const [slowAccess, setSlowAccess] = useState(false);
  useEffect(() => {
    setSlowAccess(false);
    if (!pendingAccess) return;
    const timer = window.setTimeout(() => setSlowAccess(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [pendingAccess, userId]);

  if (pendingAccess) {
    if (!slowAccess) return <PageSkeleton fullScreen />;
    return (
      <main className="grid min-h-svh place-items-center p-6">
        <section className="max-w-md space-y-3">
          <h1 className="text-xl font-semibold">Your workspace is taking longer to open</h1>
          <p role="status" className="text-sm text-muted-foreground">Galaxy is still checking your session.</p>
          <Button onClick={() => window.location.reload()}>Retry this page</Button>
        </section>
      </main>
    );
  }

  // Not authenticated - redirect to appropriate login
  if (!user) {
    const agentPages = ["/apex-daily-numbers", "/agent-portal", "/numbers"];
    const isAgentPage = agentPages.some((page) => location.pathname.startsWith(page));
    const loginPath = isAgentPage ? "/agent-login" : "/login";
    return <Navigate to={loginPath} state={{ from: location }} replace />;
  }

  if (rolesUnavailable) {
    return (
      <main className="flex min-h-svh items-center justify-center p-6">
        <section className="w-full max-w-md space-y-4 rounded-xl border bg-card p-6 text-card-foreground">
          <div role="status">
            <h1 className="text-xl font-semibold">Account access couldn’t be checked</h1>
            <p className="mt-2 text-sm text-muted-foreground">Your session is still signed in. Retry to check your access.</p>
          </div>
          <Button type="button" variant="ghost" onClick={() => void signOut()}>Sign out</Button>
          <Button type="button" onClick={retryRoles} disabled={isLoading}>
            {isLoading ? "Checking access…" : "Retry access check"}
          </Button>
        </section>
      </main>
    );
  }

  if (signInCode) {
    return (
      <Suspense fallback={<PageSkeleton fullScreen />}>
        <SignInCodeGate
          key={signInCode.challengeId || "rate-limited"}
          pending={signInCode}
          onVerified={() => void completeSignInCode?.()}
          onNewChallenge={(next) => updateSignInCode?.(next)}
          onSignOut={() => void signOut()}
        />
      </Suspense>
    );
  }

  if (workspacePending) return <Suspense fallback={<PageSkeleton />}><ApplicantHome key={user.id} /></Suspense>;

  // Admin required but user is not admin (or manager/presenter/allowed-role when opted-in).
  // Say so instead of bouncing to another home (the silent redirect went away on
  // 2026-10-15): a person following a shared link needs to know what was refused
  // and where they can go. The server (RLS, SECURITY INVOKER views, gated RPCs)
  // stays the real boundary; this panel is a message, not a lock. VA managers
  // keep /va-team as their safe destination, everyone else gets /dashboard.
  if (requireAdmin && !isAdmin && !(allowManagers && isManager) && !(allowPresenters && isPresenter) && !roleAllowed) {
    return (
      <AccessDeniedPanel
        pathname={location.pathname}
        requirement={describeAccessRequirement({ requireAdmin, allowManagers, allowPresenters, allowRoles })}
        homeHref={safeHomeHref({ isVaManager })}
      />
    );
  }

  // Allow all authenticated users
  return <Fragment key={user.id}>{children}</Fragment>;
}
