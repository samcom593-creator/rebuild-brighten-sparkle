import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "@/hooks/useAuth";
import { useLocation } from "react-router-dom";
import { AlertTriangle, RefreshCw, X } from "lucide-react";
// wave-42 (2026-06-08): supabase dynamic-imported inside probe(). This banner is mounted
// eagerly via App.tsx's <Suspense fallback={null}><SupabaseHealthBanner /></Suspense> so
// the lazy chunk fetches during cold landing — top-level static import dragged
// vendor-supabase (45 KB gz) onto cold-landing transfers via this chunk's static graph.
// Pushing into probe() means the banner chunk has zero static supabase edge; vendor-
// supabase only loads when the first probe actually fires.
//
// MP-515 correction: the rest of that sentence used to read "delayed below to 30s
// post-mount so Lighthouse never simulates long enough to trigger it". It does not.
// The delay is real wall-clock time and a mobile audit of this site runs 46.9s of it,
// so the probe fired on every audit. The probe is now armed only for a signed-in
// session, which is also the only session that can act on the answer.

/**
 * SupabaseHealthBanner — pings PostgREST every 60s with a 6s timeout.
 * Shows an amber banner with elapsed-down time + manual retry while
 * the data plane is hung. Auto-clears the moment a probe succeeds.
 *
 * Why this exists: 2026-04-29/30 — Supabase data plane locked up
 * (Postgres connection pool exhausted by pg_net response queue).
 * Site loaded (Vercel was fine) but every dashboard query spun
 * forever with no signal to the user.
 */

// Isolated 1s ticker — only mounts when the banner is visible so
// the outer component doesn't re-render 3,600x/hr during normal operation.
function ElapsedSince({ since }: { since: Date }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  const secs = Math.floor((Date.now() - since.getTime()) / 1000);
  if (secs < 60) return <>{secs}s</>;
  if (secs < 3600) return <>{Math.floor(secs / 60)}m</>;
  return <>{Math.floor(secs / 3600)}h {Math.floor((secs % 3600) / 60)}m</>;
}

function SecondsSince({ since }: { since: Date }) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick(n => n + 1), 1000);
    return () => clearInterval(id);
  }, []);
  return <>{Math.max(1, Math.floor((Date.now() - since.getTime()) / 1000))}s ago</>;
}

// MP-517: signed-out visitors are disarmed on the landing page (the CLS reason
// documented in the effect below), but a locked-out person on the LOGIN page is
// exactly who needs to be told the backend is down instead of shown a bare
// "invalid login" toast. Auth routes have no landing-page CLS budget to protect,
// so arm there too.
//
// MP-519: this used to read window.location.pathname during render, with
// nothing subscribed to it, because the banner was mounted ABOVE <BrowserRouter>
// in App.tsx. A client-side <Link> click changes the URL without re-rendering
// anything outside the router, and the arming effect below keyed on [user]
// alone -- so every visitor who reached /login by clicking "Agent Login"
// (10 in-app link sites, the landing navbar among them) got a disarmed probe
// and the bare auth toast MP-517 set out to replace. The banner now mounts
// INSIDE the router and reads useLocation(), which is reactive. Being inside
// the router is load-bearing, not incidental: if it is ever hoisted back out,
// useLocation() throws immediately instead of silently reverting to a route
// value that never updates.
export function isAuthPath(pathname: string): boolean {
  return pathname.startsWith("/login") || pathname.startsWith("/agent-login") || pathname.startsWith("/magic-login");
}

export function SupabaseHealthBanner() {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const onAuth = isAuthPath(pathname);
  // MP-519: a boolean, not the user object. The effect below must NOT re-arm
  // (and reset the 30s first-probe delay) every time the auth provider hands
  // back a new object identity on a token refresh.
  const signedIn = !!user;
  const [state, setState] = useState<"ok" | "slow" | "down">("ok");
  const [dismissed, setDismissed] = useState(false);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);
  const [downSince, setDownSince] = useState<Date | null>(null);
  const [probing, setProbing] = useState(false);
  const probeRef = useRef<() => Promise<void>>(async () => {});
  const failStreak = useRef(0);

  // MP-522: a signed-out visitor on /login was told "This page will sign you in
  // automatically the moment it recovers." Nothing did. Login.tsx has zero
  // useEffect and zero onAuthStateChange subscriptions, and this module exports
  // nothing but isAuthPath -- there is no channel by which a recovery could
  // reach the sign-in form. The sentence was false the day it shipped, and it
  // was addressed to the one person who cannot tell: someone already locked
  // out, who has just been told the failure is not their password.
  //
  // Making that promise TRUE would mean holding their password in memory across
  // an outage and replaying it on recovery -- a worse thing than the bug. So the
  // promise is narrowed to one this component can keep with what it already
  // has: it tells them.
  //
  // Recovery used to render as the bar silently vanishing. For a signed-in user
  // that is correct -- their dashboards simply start answering. For someone
  // sitting on the login page who was asked to wait, the only signal they had
  // disappearing with no instruction is the same non-event as never having been
  // told at all.
  const [recovered, setRecovered] = useState(false);
  // Only claim a recovery for an outage the visitor actually SAW. A "we're back"
  // bar on a session that was never shown a problem is noise, and a dismissed
  // bar was not seen either -- hence the dismissal is read, not assumed.
  const sawProblem = useRef(false);
  const dismissedRef = useRef(false);
  dismissedRef.current = dismissed;

  const markProblem = useCallback(() => {
    sawProblem.current = true;
    setRecovered(false);
  }, []);

  const probe = useCallback(async () => {
    setProbing(true);
    // MP-521: load our own client BEFORE arming the database timer.
    //
    // This used to sit inside the timed span: the 6000ms AbortController and the
    // performance.now() sample that feeds the `ms > 3000` "slow" bar were both
    // started ABOVE `await import(...)`, so the 44.8 KB gz / 170 KB raw
    // vendor-supabase chunk this probe pulls on its first run was being counted
    // as database latency. Measured on the live landing page, where this probe
    // is the first importer of that chunk: at 2G the probe computed 5361ms of
    // which 5278ms was its own download and the query itself took 85ms, and on a
    // slower link the import alone blew the 6000ms abort — reporting "The
    // database is not answering" about a database answering in 85ms.
    //
    // MP-430 saw this symptom ("a 6s abort on Sam's building Wi-Fi was rendering
    // 'Postgres data plane unresponsive' across every page") and debounced it to
    // two consecutive failures. That helps the "down" verdict, because the second
    // probe finds the module already resolved and pays no download — but "slow"
    // arms on the FIRST probe with no debounce, and "slow" renders this banner
    // just as "down" does. The timer was measuring the wrong interval; the fix is
    // to stop timing our own code, not to widen the bar.
    //
    // A failed import is NOT a database verdict. We could not look, so we say
    // nothing: state and failStreak are left untouched rather than spending a
    // strike on a fault that is ours. Bounded so a hung chunk fetch cannot leave
    // the probe wedged with probing=true forever.
    //
    // The loser of this race must be cleaned up. A bare
    // `Promise.race([import(...), rejectAfter(20s)])` leaves a live 20s timer on
    // every probe whose rejection lands after the race has already settled --
    // an unhandled rejection in Sam's console once a minute, and a fake-timer
    // test that advances 60s to reach the second probe detonates the first
    // probe's abandoned timer. So: keep the handle, clear it in finally, and
    // mark the loser handled.
    let supabase: (typeof import("@/integrations/supabase/client"))["supabase"];
    let importTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      const giveUp = new Promise<never>((_, rej) => {
        importTimer = setTimeout(() => rej(new Error("client chunk load timed out")), 20000);
      });
      // Marking the race LOSER handled is the whole point: whichever of the two
      // settles second must not surface as an unhandled rejection. A real import
      // failure still reaches the catch below, via Promise.race.
      giveUp.catch(() => {}); // empty-catch-allow:race-loser-must-not-be-unhandled
      const mod = await Promise.race([import("@/integrations/supabase/client"), giveUp]);
      supabase = mod.supabase;
    } catch {
      setProbing(false);
      return;
    } finally {
      if (importTimer !== undefined) clearTimeout(importTimer);
    }
    const ctrl = new AbortController();
    const timeout = setTimeout(() => ctrl.abort(), 6000);
    const t0 = performance.now();
    try {
      const { error } = await supabase
        .from("system_settings")
        .select("key")
        .limit(1)
        .abortSignal(ctrl.signal);
      const ms = performance.now() - t0;
      // 42501 is Postgres itself refusing the read, so it is up. An applicant waiting for team access is refused
      // every time; counting that as an outage told each of them the database was down (2026-12-29).
      if (error && error.code !== "42501") {
        // MP-430: one failed probe on a shared or throttled link is not an
        // outage. A 6 s abort on Sam's building Wi-Fi was rendering
        // "Postgres data plane unresponsive" across every page. Two
        // consecutive failures are the bar; the first reads as slow.
        failStreak.current += 1;
        setState(failStreak.current >= 2 ? "down" : "slow");
        if (failStreak.current >= 2) setDownSince((prev) => prev ?? new Date());
        markProblem();
      } else if (ms > 3000) {
        failStreak.current = 0;
        setState("slow");
        markProblem();
      } else {
        failStreak.current = 0;
        if (sawProblem.current && !dismissedRef.current) setRecovered(true);
        sawProblem.current = false;
        setState("ok");
        setDownSince(null);
        setDismissed(false);
      }
    } catch {
      failStreak.current += 1;
      setState(failStreak.current >= 2 ? "down" : "slow");
      if (failStreak.current >= 2) setDownSince((prev) => prev ?? new Date());
      markProblem();
    } finally {
      clearTimeout(timeout);
      setLastChecked(new Date());
      setProbing(false);
    }
  }, [markProblem]);

  probeRef.current = probe;

  useEffect(() => {
    // MP-515: signed-out visitors never arm the probe at all.
    //
    // wave-42 delayed the first probe by 30s "so Lighthouse audits (typically
    // 6-10s of simulated load) never trigger the dynamic-import of vendor-
    // supabase". That mitigation was calibrated against the WRONG CLOCK. 6-10s
    // is Lighthouse's SIMULATED metric time; the timer here is real wall clock,
    // and a mobile audit of this site runs 46.9s of it. So the probe fired at
    // +30s of every audit, failed, and mounted this banner at ~+36.5s — which
    // displaced the entire page 61px and put CLS at 0.0741 against a 0.05
    // budget. Measured, not inferred: same single shift, same [0,0,412,823] ->
    // [0,61,412,762] rects, on a GitHub runner and on a laptop, 4 runs.
    //
    // Gating on the session is the honest fix rather than a longer delay: a
    // longer timer only moves the failure to a slower audit, and this is an ops
    // instrument. A signed-out visitor on the public recruiting page cannot act
    // on "Postgres data plane unresponsive" — it costs them a layout shift and
    // an amber outage bar over Sam's landing page to tell them something only
    // Sam and his agents can do anything about.
    // MP-517: arm for a signed-in session anywhere, OR any signed-out visitor
    // sitting on an auth route. The signed-out login visitor gets a fast first
    // probe (no landing-page CLS budget here) so a real outage surfaces in
    // seconds rather than 30s, plus a tighter poll so recovery clears the
    // notice quickly and signs them straight in.
    if (!signedIn && !onAuth) return;
    const firstDelay = signedIn ? 30_000 : 3_000;
    const pollMs = signedIn ? 60_000 : 12_000;
    // MP-SITE-SPEED (2026-11-27): the poll used to run regardless of tab
    // visibility, so every forgotten tab kept probing Postgres all night.
    // Edge logs for 11 business hours showed ~2,960 browser probes
    // (select=key&limit=1) from ~12 clients, continuing overnight when nobody
    // was looking at a page. A hidden tab now pauses the interval and probes
    // once the moment it becomes visible again, so the banner is still current
    // the instant someone looks at it and costs nothing while they do not.
    let id: ReturnType<typeof setInterval> | undefined;
    const hidden = () => typeof document !== "undefined" && document.visibilityState === "hidden";
    const start = () => {
      if (id === undefined) id = setInterval(() => probeRef.current(), pollMs);
    };
    const stop = () => {
      if (id !== undefined) {
        clearInterval(id);
        id = undefined;
      }
    };
    const onVisibility = () => {
      if (hidden()) {
        stop();
      } else {
        probeRef.current();
        start();
      }
    };
    const initial = setTimeout(() => probeRef.current(), firstDelay);
    if (!hidden()) start();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(initial);
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [signedIn, onAuth]);

  // MP-522: the recovery notice is scoped to the signed-out auth route on
  // purpose. It exists because a person there has a blocked action waiting on
  // the answer. A signed-in user has none -- their next query simply works -- so
  // their banner still clears silently, and the test asserting that is left
  // untouched as the proof this stayed in scope.
  const showRecovered = recovered && !signedIn && onAuth;
  if (!signedIn && !onAuth) return null;
  if (showRecovered) {
    return (
      <div className="sticky top-0 z-50 bg-emerald-500/95 text-emerald-950 border-b border-emerald-700 px-4 py-2 flex items-center justify-between gap-3 text-sm">
        <div className="flex items-center gap-2 min-w-0">
          <RefreshCw className="h-4 w-4 flex-shrink-0" />
          <span className="truncate">
            <strong>Servers are back</strong> · Try signing in again.
          </span>
        </div>
        <button
          onClick={() => setRecovered(false)}
          className="hover:bg-emerald-600/40 rounded p-1 flex-shrink-0"
          aria-label="Dismiss"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    );
  }
  if (dismissed || state === "ok") return null;

  const message = !signedIn
    ? (state === "down"
        ? "We can't reach our servers right now. This is a temporary issue on our side, not your email or password. Leave this page open. It will tell you the moment the servers are back."
        : "Servers are responding slowly. Sign-in may take a few seconds.")
    : (state === "down"
        ? "The database is not answering. Dashboards may load slowly or show stale numbers until it recovers."
        : "Backend is sluggish. Some queries are taking >3s.");

  return (
    <div className={`sticky top-0 z-50 ${signedIn ? "lg:ml-[240px] " : ""}bg-amber-500/95 text-amber-950 border-b border-amber-700 px-4 py-2 flex items-center justify-between gap-3 text-sm`}>
      <div className="flex items-center gap-2 min-w-0">
        <AlertTriangle className="h-4 w-4 flex-shrink-0" />
        <span className="truncate">
          <strong>{!signedIn ? (state === "down" ? "Temporarily unavailable" : "Slow connection") : `Data connection ${state === "down" ? "down" : "slow"}`}</strong> · {message}
          {state === "down" && downSince && (
            <span className="opacity-70"> (<ElapsedSince since={downSince} />)</span>
          )}
          {lastChecked && (
            <span className="hidden sm:inline opacity-70"> · last checked <SecondsSince since={lastChecked} /></span>
          )}
        </span>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        <button
          onClick={() => probeRef.current()}
          disabled={probing}
          className="flex items-center gap-1 px-2 py-0.5 rounded text-xs hover:bg-amber-600/40 disabled:opacity-50"
          aria-label="Retry now"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${probing ? "animate-spin" : ""}`} />
          <span className="hidden sm:inline">Retry</span>
        </button>
        <button
          onClick={() => setDismissed(true)}
          className="hover:bg-amber-600/40 rounded p-1"
          aria-label="Dismiss"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
