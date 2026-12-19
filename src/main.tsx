import { createRoot } from "react-dom/client";
import App from "./App.tsx";
import "./index.css";
import { initWebVitals } from "./shared/lib/webVitals";
import { installRippleOrigin, installRevealObserver } from "./lib/gameFx";
import { bootAnalytics } from "./lib/analyticsBoot";
import { inject as injectVercelAnalytics } from "@vercel/analytics";
import { captureAttribution } from "./lib/attribution";
import { installChunkRecovery } from "./lib/chunkRecovery";
import { installDeploymentDrafts } from "./lib/deploymentDrafts";
import { requestDeploymentRefresh } from "./lib/deploymentRefresh";
import { initDemoMode } from "./lib/demoMode";

// FIRST thing on boot, before React mounts and before the router can swallow
// the query string. A visitor landing on /?utm_source=google&gclid=... then
// clicking through to /apply loses every param on that client-side route
// change — which is why 776 of 783 applications recorded utm_source = NULL.
// This persists the landing signals so the submit path can still read them.
captureAttribution();
// Must run before the first query leaves the app, and before the router can
// swallow ?demo=1 on a client-side navigation — same reason captureAttribution
// runs here rather than inside React.
initDemoMode();
installDeploymentDrafts();
installChunkRecovery();

const hostedPreview = Boolean(import.meta.env.VITE_GALAXY_PREVIEW_MODE);
if (!hostedPreview) initWebVitals();
installRippleOrigin();
installRevealObserver();
if (!hostedPreview) bootAnalytics();
// Vercel Web Analytics — the ONLY visitor/funnel telemetry that needs no
// third-party account. GA4/Meta/PostHog above stay dark until their VITE_ ids
// are set, so until this landed the recruiting funnel had zero live pageview
// data: every dollar of IG ad-spend hitting /apply was unmeasured. inject()
// auto-tracks react-router route changes and captures ?utm_* on the landing
// view. Gated by hostedPreview for the same reason as bootAnalytics: Lovable's
// stale copy must not pollute the production funnel's numbers.
if (!hostedPreview) injectVercelAnalytics();

// ── PWA: autoUpdate + clientsClaim means new SW takes over IMMEDIATELY
// on deploy. We still hard-reload ONCE when the controller changes so
// the user sees the newest bundle without a stale paint.
//
// wave-45 (2026-06-09): registration deferred to requestIdleCallback after
// `load` so the SW install does NOT block the LCP/TBT window on cold mobile
// landings. vite.config.ts sets `injectRegister: false` to kill the eager
// /registerSW.js <script> tag that vite-plugin-pwa otherwise injects into
// <head>. Live mobile Lighthouse on e1530c22 saw registerSW.js as a 112ms
// long task on the main thread — by the time idle fires, LCP is paid and
// the SW install runs in dead time. Subsequent visits remain fast because
// the content-hashed bundles are already cached (the page itself is
// fetched network-first; see the "navigate" route in vite.config.ts).
/** The build id the site serves right now, or null when it cannot be read (offline, blocked). */
function fetchServedBuildId(): Promise<string | null> {
  return fetch("/version.json", { cache: "no-store" })
    .then((r) => (r.ok ? r.json() : null))
    .then((v: { id?: string } | null) => v?.id ?? null)
    /* empty-catch-allow:version-probe-optional — offline or blocked probe must never break boot */
    .catch(() => null);
}

if (hostedPreview && "serviceWorker" in navigator) {
  // Existing browser visits can carry a worker from an older preview build.
  // empty-catch-allow:preview-sw-unregister — it must not block the preview from opening.
  void navigator.serviceWorker.getRegistrations()
    .then(registrations => Promise.allSettled(registrations.map(registration => registration.unregister())))
    .catch(error => console.warn("Unable to clear the preview service worker.", error));
} else if ("serviceWorker" in navigator) {
  const register = () =>
    // empty-catch-allow:sw-register — service worker registration is opportunistic; failure just means no offline shell.
    navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {});

  const scheduleRegister = () => {
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout?: number }) => number;
    };
    if (typeof w.requestIdleCallback === "function") {
      w.requestIdleCallback(register, { timeout: 5000 });
    } else {
      setTimeout(register, 2000);
    }
  };

  if (document.readyState === "complete") {
    scheduleRegister();
  } else {
    window.addEventListener("load", scheduleRegister, { once: true });
  }

  // 2026-08-30 — every FIRST-TIME visitor was loading this site twice.
  //
  // On a first visit navigator.serviceWorker.controller is null. The SW
  // registers, installs, activates and takes control, which fires
  // controllerchange — and this handler reloaded the page. The `reloading`
  // flag only stopped a second fire within one page instance; it could not
  // stop the first-install reload at all. Measured on a cold profile against
  // production: the main frame navigated 3 times for one visit, and
  // Lighthouse scored the `redirects` audit 0 with "Est savings of 4,150 ms"
  // while showing the SAME url twice — a client-side self-reload, not an
  // HTTP redirect (curl confirms 0 HTTP redirects, 200 straight from cache).
  // That cost lands on exactly the people who matter most: a recruit opening
  // a manager's /r/ link for the first time.
  //
  // A reload is only ever worth it when an EXISTING controller is REPLACED,
  // i.e. a genuinely new shell took over a page that was already running the
  // old one. On a first install there is nothing stale to refresh away — the
  // bundle in memory was just fetched from the network this instant.
  //
  // 2026-12-19: pages are now fetched network-first, so a tab opened after a
  // deploy is already running the live build when the new worker takes over.
  // Reloading it then bought nothing and cost the agent their place. Reload
  // only when the build this tab runs is no longer the one being served.
  const hadController = Boolean(navigator.serviceWorker.controller);
  let reloading = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!hadController || reloading) return;
    void fetchServedBuildId().then((served) => {
      if (reloading || !served || served === "dev" || typeof __BUILD_ID__ === "undefined" || served === __BUILD_ID__) return;
      reloading = true;
      requestDeploymentRefresh({ reload: () => window.location.reload() });
    });
  });

  // Check for a new shell after install, when the tab becomes visible, and
  // periodically during long sessions. Route changes deliberately do not
  // trigger an update request: that made every in-app navigation compete
  // with another service-worker fetch.
  navigator.serviceWorker.ready.then(reg => {
    // empty-catch-allow:sw-update-poll — update polling is best-effort; transient failures self-heal on next tick.
    const tryUpdate = () => reg.update().catch(() => {});
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") tryUpdate();
    });
    setInterval(tryUpdate, 15 * 60 * 1000);
    tryUpdate();
  });
}

// ── Stale-client self-heal ───────────────────────────────────────────────────
// 2026-08-18: Sam hard-refreshed for two days and still saw an old UI. One cause
// was an entirely different HOST (Lovable's copy of this app serves months-old
// bundles). For clients on the real domain, this closes the remaining class:
// a wedged service worker or HTTP cache pinning an old shell. On load and on
// tab-visible, compare the RUNNING build id against /version.json (no-store).
// On mismatch: unregister every SW, delete every cache, reload — once per
// server build id, so a broken deploy can never cause a reload loop.
if (typeof window !== "undefined") {
  const healCheck = () => {
    fetch("/version.json", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((v: { id?: string } | null) => {
        const served = v?.id;
        if (!served || served === "dev" || typeof __BUILD_ID__ === "undefined") return;
        if (served === __BUILD_ID__) return;
        const guard = `apex-healed:${served}`;
        if (localStorage.getItem(guard)) return; // already tried for this build
        requestDeploymentRefresh({
          priority: 2,
          prepare: async () => {
            const tasks: Promise<unknown>[] = [];
            if ("serviceWorker" in navigator) {
              tasks.push(navigator.serviceWorker.getRegistrations()
                .then((regs) => Promise.allSettled(regs.map((r) => r.unregister()))));
            }
            if ("caches" in window) {
              tasks.push(caches.keys().then((keys) => Promise.allSettled(keys.map((key) => caches.delete(key)))));
            }
            await Promise.allSettled(tasks);
          },
          reload: () => {
            localStorage.setItem(guard, String(Date.now()));
            window.location.reload();
          },
        });
      })
      /* empty-catch-allow:version-probe-optional — offline or blocked probe must never break boot */
      .catch(() => {});
  };
  healCheck();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") healCheck();
  });
  // 2026-11-03: also heal on window focus and on a 2-min timer, so a tab that
  // never loses visibility (operator staring at one screen) still picks up a new
  // deploy instead of showing a stale, empty-looking page. The build-id guard
  // keeps it to one reload per new server build, so this never loops.
  window.addEventListener("focus", healCheck);
  window.setInterval(healCheck, 120000);
}

createRoot(document.getElementById("root")!).render(<App />);
