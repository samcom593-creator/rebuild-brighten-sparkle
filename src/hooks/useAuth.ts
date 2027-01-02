import React, { useState, useEffect, useCallback, useMemo, useRef, createContext, useContext, ReactNode } from "react";
import type { User, Session } from "@supabase/supabase-js";
import { withRequestDeadline } from "@/lib/requestDeadline";
import type { PendingSignInCode } from "@/components/auth/SignInCodeGate";
import { setDeploymentDraftUser } from "@/lib/deploymentDrafts";
import { useIdleSession } from "@/shared/auth/useIdleSession";

// wave-19 (2026-06-04): supabase pulled out of module-scope static graph.
// useAuth was the LAST eager static-import edge from App.tsx → vendor-supabase
// (waves 15 + 16 detached ErrorBoundary, SupabaseHealthBanner, ProtectedRoute).
// With this anchor severed, vendor-supabase exits the cold-landing modulepreload
// chain entirely — ~47 kB gz saved on every first visit.
//
// Trade-off: the first call to supabase inside AuthProvider's useEffect now waits
// for the dynamic-import chunk to resolve before getSession() can fire. That delays
// the signed-in/signed-out branch by ~50-150ms on a cold landing, but no landing
// component renders auth-gated UI before that resolves (Navbar's login/dashboard
// toggle waits on `isLoading=true`).
//
// Singleton-promise pattern: the first caller starts the dynamic import; every
// subsequent caller awaits the same resolved promise — no double-imports, no
// races.
type SupabaseClientModule = typeof import("@/integrations/supabase/client");
let supabasePromise: Promise<SupabaseClientModule["supabase"]> | null = null;
function getSupabase() {
  if (!supabasePromise) {
    supabasePromise = import("@/integrations/supabase/client").then((m) => m.supabase);
  }
  return supabasePromise;
}
// wave-18 (2026-06-04): SessionWarningDialog lazy-loaded. It uses radix
// AlertDialog — the single eager edge that dragged the entire vendor-radix
// chunk onto every cold landing visit because useAuth is AuthProvider's
// module and AuthProvider sits above every route. The dialog only renders
// when an authenticated user has been idle ~59 minutes (showWarning=true),
// so deferring the chunk costs nothing for the 99%+ of sessions that never
// hit the warning state.
const SessionWarningDialog = React.lazy(() =>
  import("@/shared/auth/SessionWarningDialog").then((m) => ({
    default: m.SessionWarningDialog,
  })),
);
import { setTelemetryUser, track } from "@/shared/telemetry/track";
import { ErrorBoundary } from "@/components/ErrorBoundary";

interface Profile {
  id: string;
  user_id: string;
  email: string;
  full_name: string | null;
  phone: string | null;
  avatar_url: string | null;
  bio: string | null;
  city: string | null;
  state: string | null;
  instagram_handle: string | null;
}

export type AppRole = "admin" | "manager" | "agent" | "va_manager" | "va" | "recruiter";

/**
 * The switchable operating mode an admin sets per person (agents.account_mode,
 * MP-331). Drives which home screen and nav a person gets. VA staff have no
 * agents row, so their mode is derived from user_roles instead.
 */
export type AccountMode = "admin" | "manager" | "agency_owner" | "recruiter" | "va" | "va_manager" | "agent";

interface UserRole {
  role: AppRole;
}

interface AuthContextValue {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  roles: UserRole[];
  rolesUnavailable: boolean;
  retryRoles: () => void;
  isLoading: boolean;
  isAdmin: boolean;
  isManager: boolean;
  isAgent: boolean;
  isVaManager: boolean;
  isVa: boolean;
  isRecruiter: boolean;
  /** Raw agents.account_mode for this login (null when no agents row, e.g. VA staff). */
  accountMode: string | null;
  /** True when an agents row is linked to this login. A role-agent login without one is an applicant. */
  hasAgentRecord: boolean;
  workspacePending?: boolean;
  /** Set while this sign-in (new device or region) still needs its emailed code; the workspace stays closed. */
  signInCode?: PendingSignInCode | null;
  /** The gate got a fresh code (resend). */
  updateSignInCode?: (pending: PendingSignInCode) => void;
  /** The code was accepted: re-run the access checks and open the workspace. */
  completeSignInCode?: () => Promise<void>;
  /** The mode that decides home screen + nav. Admin always wins; otherwise account_mode, falling back to roles. */
  effectiveMode: AccountMode;
  hasRole: (role: AppRole) => boolean;
  signUp: (email: string, password: string, fullName?: string) => Promise<any>;
  signIn: (email: string, password: string) => Promise<any>;
  signOut: () => Promise<{ error: any }>;
  refreshProfile: () => void;
}

/** How long to wait before asking again after an access check got no usable answer. */
const RECHECK_RETRY_MS = 15_000;

/** 401 and 403 are the server refusing this login. No status, 408, 429 and 5xx are not an answer. */
function isAccessRefusal(status: number | undefined) {
  return status === 401 || status === 403;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [roles, setRoles] = useState<UserRole[]>([]);
  const [workspacePending, setWorkspacePending] = useState(false);
  const [signInCode, setSignInCode] = useState<PendingSignInCode | null>(null);
  const [accountMode, setAccountMode] = useState<string | null>(null);
  const [hasAgentRecord, setHasAgentRecord] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [rolesLoading, setRolesLoading] = useState(true);
  const [rolesUnavailable, setRolesUnavailable] = useState(false);

  // Ref to track the last user ID we fetched data for — prevents duplicate fetches
  const lastFetchedUserId = useRef<string | null>(null);
  // Ref to track current user ID — prevents creating new user object references on token refresh
  const currentUserIdRef = useRef<string | null>(null);
  // Identity alone is insufficient after A → B → A. Only the current request
  // generation may publish profile, roles, mode, or completion state.
  const requestGenerationRef = useRef(0);
  const identityCacheResetRef = useRef<{ generation: number; promise: Promise<void> } | null>(null);
  const isCurrentUserRequest = useCallback((userId: string | null, generation: number) =>
    currentUserIdRef.current === userId && requestGenerationRef.current === generation, []);

  const fetchProfile = useCallback(async (userId: string, generation = requestGenerationRef.current) => {
    const supabase = await getSupabase();
    if (!isCurrentUserRequest(userId, generation)) return;
    const { data } = await supabase
      .from("profiles")
      .select("*")
      .eq("user_id", userId)
      .maybeSingle();
    if (!isCurrentUserRequest(userId, generation)) return;

    // Auth owns email synchronization. A cached session can still carry the
    // old address after confirmation on another device.
    setProfile(data);
  }, [isCurrentUserRequest]);

  const fetchAccess = useCallback(async (userId: string, generation = requestGenerationRef.current) => {
    if (!isCurrentUserRequest(userId, generation)) return;
    setRolesLoading(true);
    try {
      const supabase = await getSupabase();
      if (!isCurrentUserRequest(userId, generation)) return;
      const admission = await withRequestDeadline(8_000, "Workspace admission timed out.", signal =>
        supabase.rpc("galaxy_workspace_admitted").abortSignal(signal));
      if (!isCurrentUserRequest(userId, generation)) return;
      if (admission.error) throw admission.error;
      setWorkspacePending(admission.data !== true);
      if (admission.data !== true) {
        setSignInCode(null);
        setRoles([]); setAccountMode(null); setHasAgentRecord(false); setRolesUnavailable(false);
        return;
      }
      // Lockdown 2026-12-08: a new device or region must enter the emailed code before any workspace read.
      // The database refuses unverified sessions either way; this only shows the code screen first.
      const { checkSignIn } = await import("@/lib/signInCode");
      const signInState = await withRequestDeadline(15_000, "Sign-in check timed out.", () => checkSignIn());
      if (!isCurrentUserRequest(userId, generation)) return;
      if (signInState.status === "code_required" || signInState.status === "rate_limited") {
        setSignInCode(signInState.status === "code_required"
          ? { challengeId: signInState.challengeId, sentTo: signInState.sentTo, locationLabel: signInState.locationLabel }
          : { challengeId: "", sentTo: null, locationLabel: null, rateLimited: true });
        setRoles([]); setAccountMode(null); setHasAgentRecord(false); setRolesUnavailable(false);
        return;
      }
      setSignInCode(null);
      const [roleRead, modeRead] = await withRequestDeadline(8_000, "Account access check timed out.", signal =>
        Promise.all([
          supabase.from("user_roles").select("role").eq("user_id", userId).abortSignal(signal),
          supabase.from("agents").select("account_mode").eq("user_id", userId)
            .order("created_at", { ascending: false }).limit(1).abortSignal(signal).maybeSingle(),
        ]),
      );
      if (!isCurrentUserRequest(userId, generation)) return;
      if (roleRead.error || modeRead.error) {
        setRolesUnavailable(true);
        return;
      }
      setRoles(roleRead.data ?? []);
      setAccountMode(modeRead.data?.account_mode ?? null);
      setHasAgentRecord(modeRead.data != null);
      setRolesUnavailable(false);
    } catch {
      if (isCurrentUserRequest(userId, generation)) setRolesUnavailable(true);
    } finally {
      if (isCurrentUserRequest(userId, generation)) setRolesLoading(false);
    }
  }, [isCurrentUserRequest]);

  const retryRoles = useCallback(() => {
    if (user && (rolesUnavailable || workspacePending) && !rolesLoading) void fetchAccess(user.id);
  }, [user, rolesUnavailable, workspacePending, rolesLoading, fetchAccess]);

  // Admission can change while an already signed-in workspace is open. Recheck only
  // the caller's admission bit unless its answer changed. Hidden tabs do no polling.
  useEffect(() => {
    const id = user?.id;
    if (!id || rolesLoading || isLoading || rolesUnavailable) return;
    let active = true;
    let checking = false;
    let checkedAt = 0;
    let refusals = 0;
    let retryTimer: number | undefined;
    const check = async (force = false) => {
      if (document.visibilityState === "hidden" || checking || (!force && Date.now() - checkedAt < 15_000)) return;
      checking = true;
      checkedAt = Date.now();
      window.clearTimeout(retryTimer);
      try {
        const db = await getSupabase();
        const result = await withRequestDeadline(8_000, "Workspace check timed out.", signal =>
          db.rpc("galaxy_workspace_admitted").abortSignal(signal));
        if (!active || currentUserIdRef.current !== id) return;
        if (result.error || typeof result.data !== "boolean") {
          refusals = isAccessRefusal(result.status) ? refusals + 1 : 0;
          throw new Error("Workspace access could not be verified.");
        }
        refusals = 0;
        if (!result.data && !workspacePending) {
          const generation = requestGenerationRef.current;
          setWorkspacePending(true);
          setRoles([]); setAccountMode(null); setHasAgentRecord(false);
          const { queryClient } = await import("@/shared/api/queryClient");
          if (currentUserIdRef.current === id && requestGenerationRef.current === generation) queryClient.clear();
        } else if (result.data && workspacePending) {
          void fetchAccess(id);
        }
      } catch {
        if (!active || currentUserIdRef.current !== id) return;
        // This person was already let in. A phone waking without signal, a slow
        // reply or a busy database says nothing about their access, so the page
        // they are working on stays open and the check runs again shortly. The
        // server still decides every read and write. Only a repeated refusal closes it.
        if (refusals >= 2) setRolesUnavailable(true);
        else retryTimer = window.setTimeout(() => { void check(true); }, RECHECK_RETRY_MS);
      } finally { checking = false; }
    };
    const resume = () => { void check(); };
    const storage = (event: StorageEvent) => {
      if (event.key === "galaxy-training-finished") void check(true);
    };
    window.addEventListener("focus", resume);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("storage", storage);
    const timer = window.setInterval(resume, 120_000);
    return () => {
      active = false;
      window.clearInterval(timer);
      window.clearTimeout(retryTimer);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("storage", storage);
    };
  }, [user?.id, rolesLoading, isLoading, rolesUnavailable, workspacePending, fetchAccess]);

  // The retry screen also retries by itself, so a page that first opened without
  // signal comes back without a tap.
  useEffect(() => {
    if (!user?.id || !rolesUnavailable || rolesLoading) return;
    const retry = () => { if (document.visibilityState !== "hidden") retryRoles(); };
    const timer = window.setInterval(retry, RECHECK_RETRY_MS);
    window.addEventListener("online", retry);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", retry);
    };
  }, [user?.id, rolesUnavailable, rolesLoading, retryRoles]);

  // Consolidated handler: fetches profile+roles only if userId changed
  const handleSession = useCallback(async (
    newSession: Session | null,
    isMounted: () => boolean,
    source: string
  ) => {
    if (!isMounted()) return;

    const newUserId = newSession?.user?.id ?? null;

    // Supabase replays SIGNED_IN each time the tab comes back. The same token means
    // nothing changed; a new object here would redraw every useAuth consumer.
    setSession(previous => source === "SIGNED_IN" && previous && newSession
      && previous.user?.id === newUserId && previous.access_token === newSession.access_token
      ? previous : newSession);

    // Only update user state if the identity actually changed —
    // prevents cascading re-renders across 20+ components on token refresh / tab switch
    if (newUserId !== currentUserIdRef.current || source === "SIGNED_OUT" || source === "TOKEN_REFRESH_FAILED") {
      requestGenerationRef.current += 1;
      currentUserIdRef.current = newUserId;
      lastFetchedUserId.current = null;
      setDeploymentDraftUser(newUserId);
      setUser(newSession?.user ?? null);
      setProfile(null);
      setRoles([]);
      setRolesUnavailable(false);
      setAccountMode(null);
      setWorkspacePending(false);
      setSignInCode(null);
      setHasAgentRecord(false);
      setRolesLoading(Boolean(newUserId));
      setIsLoading(true);
      const generation = requestGenerationRef.current;
      identityCacheResetRef.current = {
        generation,
        promise: (async () => {
          // QueryShell uses this singleton. Legacy private pages still have
          // global keys, so remounting their children is not sufficient.
          // Keep React Query off the anonymous landing's eager import graph.
          const { queryClient } = await import("@/shared/api/queryClient");
          if (isMounted() && isCurrentUserRequest(newUserId, generation)) queryClient.clear();
        })(),
      };
    }

    const generation = requestGenerationRef.current;
    const cacheReset = identityCacheResetRef.current;
    if (cacheReset?.generation === generation) await cacheReset.promise;
    if (!isMounted() || !isCurrentUserRequest(newUserId, generation)) return;

    if (newUserId) {
      // Skip if we already fetched for this user (dedup between getSession + onAuthStateChange)
      if (lastFetchedUserId.current === newUserId) {
        // An in-flight first load still owns the loading state. Same-user
        // refreshes keep the already resolved page and do not restart reads.
        return;
      }
      lastFetchedUserId.current = newUserId;

      // Profile fields can fill in after the access checks have opened the workspace.
      void fetchProfile(newUserId, generation).catch(() => {
        if (isCurrentUserRequest(newUserId, generation)) console.warn("Profile could not be loaded.");
      });
      await fetchAccess(newUserId, generation);
      if (isMounted() && isCurrentUserRequest(newUserId, generation)) setIsLoading(false);
    } else {
      lastFetchedUserId.current = null;
      setProfile(null);
      setRoles([]);
      setRolesUnavailable(false);
      setAccountMode(null);
      setWorkspacePending(false);
      setHasAgentRecord(false);
      setRolesLoading(false);
      setIsLoading(false);
    }
  }, [fetchProfile, fetchAccess, isCurrentUserRequest]);

  useEffect(() => {
    let isMounted = true;
    const mounted = () => isMounted;
    let unsubscribe: (() => void) | undefined;
    let authStateVersion = 0;

    const init = async () => {
      const supabase = await getSupabase();
      if (!isMounted) return;

      const { data: { subscription } } = supabase.auth.onAuthStateChange(
        async (event, session) => {
          if (!isMounted) return;
          const eventVersion = ++authStateVersion;
          const applyCurrentSession = () => {
            if (authStateVersion === eventVersion) void handleSession(session, mounted, event);
          };

          // Telemetry: capture lifecycle events (excluding noisy refreshes). A tab
          // return replays SIGNED_IN: it still names the person for later events
          // (the only thing that does on a saved session), but is not a new sign-in.
          if (event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "PASSWORD_RECOVERY" || event === "USER_UPDATED") {
            const replayed = event === "SIGNED_IN" && !!session && session.user.id === currentUserIdRef.current;
            setTelemetryUser(session?.user?.id ?? null);
            if (!replayed) track(`auth.${event.toLowerCase()}`, "auth", { hasSession: !!session });
          }

          // Handle password recovery event. Full reload is required — the
          // onAuthStateChange callback fires from Supabase after the user
          // clicks a password-reset link, and every cached user context
          // (useQuery subscribers, useAuth state, session refs) needs to
          // hard-reset from the fresh recovery session. useNavigate() would
          // preserve the pre-recovery React tree and race the auth reinit.
          //
          // Destination is /reset-password, the one page built for this: a
          // single "set new password" form. It used to be
          // /dashboard/settings?recovery=true, and Settings never read that
          // flag, so a reset link dropped the person on their PROFILE tab
          // under the profile-photo pop-up with no prompt to set anything.
          // It also overrode /reset-password itself, so the purpose-built page
          // was unreachable. Already-sent emails still point at the old URL;
          // this handler fires on that page too and forwards them here.
          if (event === "PASSWORD_RECOVERY") {
            if (window.location.pathname === "/reset-password") {
              // This event supersedes a pending startup snapshot. Resolve its
              // session here without redirecting, unless a newer event wins.
              setTimeout(applyCurrentSession, 0);
              return;
            }
            window.location.href = "/reset-password"; // internal-nav-href-allow: auth-state-change requires cache invalidation
            return;
          }

          // On token refresh, just update the session object — no refetches needed
          if (event === "TOKEN_REFRESHED") {
            if (session && session.user.id === currentUserIdRef.current) {
              setSession(session);
            } else if (session) {
              setTimeout(applyCurrentSession, 0);
            } else {
              // Token refresh failed (e.g. refresh_token_not_found) — clear stale state
              console.warn("Token refresh failed, clearing session");
              void handleSession(null, mounted, "TOKEN_REFRESH_FAILED");
              // The SDK owns invalid-session cleanup. Revoking sessions from
              // its refresh callback can deadlock or sign out other devices.
            }
            return;
          }

          // Use setTimeout(0) to avoid Supabase deadlock warning
          setTimeout(applyCurrentSession, 0);
        }
      );

      unsubscribe = () => subscription.unsubscribe();

      const initialSessionVersion = authStateVersion;
      supabase.auth.getSession().then(({ data: { session } }) => {
        // A later auth event supersedes a delayed startup session snapshot.
        if (!isMounted || authStateVersion !== initialSessionVersion) return;
        handleSession(session, mounted, "getSession");
      });
    };

    // wave-40 (2026-06-08): wave-20's requestIdleCallback(timeout:800) still
    // landed vendor-supabase (45 KB gz) in Lighthouse mobile cold-landing
    // heaviest-transfers because RIC fires on the first ~16ms idle gap after
    // FCP, and the Lighthouse audit window runs through TTI (~4-5s after
    // FCP). The chunk consistently competed with the LCP video poster for
    // bandwidth.
    //
    // Tighter pattern: detect whether a Supabase auth session already exists
    // in localStorage (key prefix `sb-<ref>-auth-token` per Supabase v2
    // default). Returning authenticated users fire init immediately so
    // Navbar's auth-tag swap doesn't lag. Anonymous landing visitors defer
    // init until first interaction (pointerdown / keydown / scroll /
    // touchstart) OR a 30s safety net — Lighthouse audits complete in 6-10s
    // so vendor-supabase never downloads during the measurement window.
    // Both Login + Apply CTAs trigger pointerdown which fires init before
    // their lazy routes finish loading the same chunk.
    const idleHandle: number | null = null;
    let timeoutHandle: number | null = null;
    let interactionHandler: (() => void) | null = null;
    const interactionEvents: Array<keyof WindowEventMap> = [
      "pointerdown",
      "keydown",
      "scroll",
      "touchstart",
    ];
    const w = window as typeof window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };

    let hasExistingSession = false;
    try {
      for (let i = 0; i < window.localStorage.length; i++) {
        const k = window.localStorage.key(i);
        if (k && /^sb-[a-z0-9]+-auth-token$/i.test(k)) {
          hasExistingSession = true;
          break;
        }
      }
    } catch { // empty-catch-allow:localstorage-incognito
      // localStorage may be blocked (private browsing, sandboxed iframe). Treat
      // as anonymous — auth still arms on interaction.
    }

    const detachInteraction = () => {
      if (!interactionHandler) return;
      for (const evt of interactionEvents) {
        window.removeEventListener(evt, interactionHandler);
      }
      interactionHandler = null;
    };

    const isLiteralLandingRoute = window.location.pathname === "/";
    const isTestMode = import.meta.env.MODE === "test";

    if (isTestMode || hasExistingSession || !isLiteralLandingRoute) {
      timeoutHandle = window.setTimeout(() => { void init(); }, 0);
    } else {
      interactionHandler = () => {
        detachInteraction();
        if (timeoutHandle !== null) {
          window.clearTimeout(timeoutHandle);
          timeoutHandle = null;
        }
        void init();
      };
      for (const evt of interactionEvents) {
        window.addEventListener(evt, interactionHandler, { once: true, passive: true });
      }
      timeoutHandle = window.setTimeout(() => {
        detachInteraction();
        void init();
      }, 30000);
    }

    return () => {
      isMounted = false;
      requestGenerationRef.current += 1;
      lastFetchedUserId.current = null;
      if (idleHandle !== null) w.cancelIdleCallback?.(idleHandle);
      if (timeoutHandle !== null) window.clearTimeout(timeoutHandle);
      detachInteraction();
      unsubscribe?.();
    };
  }, [handleSession]);

  const signUp = useCallback(async (email: string, password: string, fullName?: string) => {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        emailRedirectTo: window.location.origin,
        data: {
          full_name: fullName,
        },
      },
    });
    return { data, error };
  }, []);

  const signIn = useCallback(async (email: string, password: string) => {
    const supabase = await getSupabase();
    const { data, error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });
    return { data, error };
  }, []);

  const signOut = useCallback(async (scope: "global" | "local" = "global") => {
    const supabase = await getSupabase();
    const { error } = await supabase.auth.signOut({ scope });
    return { error };
  }, []);

  const hasRole = (role: AppRole) => {
    return roles.some((r) => r.role === role);
  };

  const isAdmin = hasRole("admin");
  const isManager = hasRole("manager");
  const isAgent = hasRole("agent");
  const isVaManager = hasRole("va_manager");
  const isVa = hasRole("va");
  const isRecruiter = hasRole("recruiter");

  // Mode resolution (MP-332). Admin always wins so a switched mode can never
  // demote Sam. Otherwise the admin-set account_mode is the source of truth;
  // the default 'agent' value is treated as "unset" so a role granted outside
  // the switcher (manager / recruiter / VA) still routes correctly.
  const effectiveMode: AccountMode = (() => {
    if (isAdmin) return "admin";
    const m = accountMode;
    if (m === "agency_owner" || m === "recruiter" || m === "manager" || m === "va" || m === "va_manager") return m;
    if (isVaManager) return "va_manager";
    if (isVa) return "va";
    if (isRecruiter) return "recruiter";
    if (isManager) return "manager";
    return "agent";
  })();
  const isFullyLoaded = !isLoading && !rolesLoading;

  const value: AuthContextValue = useMemo(() => ({
    user,
    session,
    profile,
    roles,
    rolesUnavailable,
    retryRoles,
    isLoading: !isFullyLoaded,
    isAdmin,
    isManager,
    isAgent,
    isVaManager,
    isVa,
    isRecruiter,
    accountMode,
    workspacePending,
    signInCode,
    updateSignInCode: setSignInCode,
    completeSignInCode: async () => { if (user) await fetchAccess(user.id); },
    hasAgentRecord,
    effectiveMode,
    hasRole,
    signUp,
    signIn,
    signOut,
    refreshProfile: () => user && fetchProfile(user.id),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [user, session, profile, roles, rolesUnavailable, retryRoles, isFullyLoaded, isAdmin, isManager, isAgent, isVaManager, isVa, isRecruiter, accountMode, hasAgentRecord, workspacePending, signInCode, fetchAccess, effectiveMode, signUp, signIn, signOut]);

  return React.createElement(
    AuthContext.Provider,
    { value },
    React.createElement(IdleSessionGate, {
      enabled: !!user,
      onTimeout: () => signOut("local"),
      onSignOut: signOut,
    }),
    children
  );
}

function IdleSessionGate({ enabled, onTimeout, onSignOut }: {
  enabled: boolean;
  onTimeout: () => Promise<{ error: any }>;
  onSignOut: () => Promise<{ error: any }>;
}) {
  const { showWarning, secondsRemaining, extendSession } = useIdleSession({
    enabled,
    onTimeout: async () => {
      await onTimeout();
    },
  });

  // Only mount the dialog (and trigger its lazy chunk load) when the warning
  // actually needs to be shown. open=false on radix AlertDialog still mounts
  // and ships JS — gating on showWarning fully defers the chunk.
  if (!showWarning) return null;
  // Contained: this gate sits above the whole app, so a dialog that fails to load would take every page
  // and a live dialer call down with it. Moving the mouse still keeps the session.
  return React.createElement(
    ErrorBoundary,
    { silent: true },
    React.createElement(
      React.Suspense,
      { fallback: null },
      React.createElement(SessionWarningDialog, {
        open: true,
        secondsRemaining,
        onStay: extendSession,
        onSignOut: () => {
          void onSignOut();
        },
      }),
    ),
  );
}

/**
 * The auth context, or null outside an AuthProvider. For small shared pieces (the recruiting tab bar)
 * that render inside page tests with no provider and must not throw there.
 */
export function useOptionalAuth(): AuthContextValue | null {
  return useContext(AuthContext);
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}
