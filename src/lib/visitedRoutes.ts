/**
 * Pages this browser has opened (Sam, 2026-12-08): "there should be a little highlight bubble for every tab
 * people have not searched, to show them where they're missing on the website." The sidebar puts a quiet grey dot
 * on every tab whose page is not in this list, and the shell adds each page as it is opened.
 *
 * Kept per browser in localStorage: paths only, no query strings, nothing sent anywhere.
 */
import { useSyncExternalStore } from "react";

const KEY = "galaxy:visited-routes:v1";
const listeners = new Set<() => void>();
let cache: ReadonlySet<string> | null = null;

/** "/dashboard/help?tab=desk" and "/dashboard/help/" both read as "/dashboard/help". */
export function routeKey(href: string): string {
  const path = href.split(/[?#]/)[0] || "/";
  return path.length > 1 ? path.replace(/\/+$/, "") : path;
}

function read(): ReadonlySet<string> {
  if (cache) return cache;
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    cache = new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch { cache = new Set(); } // empty-catch-allow:localstorage-incognito
  return cache;
}

export function markRouteVisited(href: string): void {
  const key = routeKey(href);
  const now = read();
  if (now.has(key)) return;
  cache = new Set([...now, key]);
  try { localStorage.setItem(KEY, JSON.stringify([...cache])); } catch { /* empty-catch-allow:localstorage-incognito */ }
  listeners.forEach((fn) => fn());
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  const onStorage = (event: StorageEvent) => { if (event.key === KEY) { cache = null; fn(); } };
  window.addEventListener("storage", onStorage);
  return () => { listeners.delete(fn); window.removeEventListener("storage", onStorage); };
}

/** The set of opened pages; re-renders when one is added, in this tab or another. */
export function useVisitedRoutes(): ReadonlySet<string> {
  return useSyncExternalStore(subscribe, read, read);
}
