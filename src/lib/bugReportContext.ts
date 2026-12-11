/**
 * Remembers where a person was and what last broke, so a bug report can say it
 * for them. Agents describe a problem as "the link doesn't work"; the page, the
 * device and the app build are what make that fixable, and nobody types those.
 */
const PAGE_KEY = "galaxy.bug-report.last-page";
const ERROR_KEY = "galaxy.bug-report.last-error";
const HELP_PATH = "/dashboard/help";
const DETAILS_LIMIT = 5000;
const SUBJECT_LIMIT = 160;
export const BUG_SUBJECT_PREFIX = "Bug report:";

function read(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key);
  } catch { // empty-catch-allow:storage-optional
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value);
  } catch { // empty-catch-allow:storage-optional
    // Private browsing: the report still sends, only without the remembered page.
  }
}

/** Called on every route change. The Help page itself is never "the page that broke". */
export function rememberPage(pathname: string): void {
  if (typeof window === "undefined" || !pathname || pathname.startsWith(HELP_PATH)) return;
  write(PAGE_KEY, pathname.slice(0, 200));
}

/** Called when a screen crashes, so the report carries the error the person never saw. */
export function rememberError(message: string): void {
  if (typeof window === "undefined" || !message) return;
  write(ERROR_KEY, `${message.slice(0, 300)} (on ${window.location.pathname.slice(0, 120)})`);
}

export function describeDevice(userAgent: string): string {
  const device = /iPhone/.test(userAgent) ? "iPhone"
    : /iPad/.test(userAgent) ? "iPad"
    : /Android/.test(userAgent) ? "Android"
    : /CrOS/.test(userAgent) ? "Chromebook"
    : /Macintosh/.test(userAgent) ? "Mac"
    : /Windows/.test(userAgent) ? "Windows"
    : "Unknown device";
  const browser = /Edg\//.test(userAgent) ? "Edge"
    : /CriOS|Chrome\//.test(userAgent) ? "Chrome"
    : /FxiOS|Firefox\//.test(userAgent) ? "Firefox"
    : /Safari\//.test(userAgent) ? "Safari"
    : "unknown browser";
  return `${device}, ${browser}`;
}

export interface BugReportContext {
  page: string;
  device: string;
  build: string;
  lastError: string | null;
}

export function readBugReportContext(): BugReportContext {
  if (typeof window === "undefined") return { page: "", device: "Unknown device", build: "dev", lastError: null };
  const installed = window.matchMedia?.("(display-mode: standalone)").matches;
  return {
    page: read(PAGE_KEY) ?? "",
    device: `${describeDevice(window.navigator.userAgent)}${installed ? ", installed app" : ""}`,
    build: typeof __BUILD_ID__ === "undefined" ? "dev" : String(__BUILD_ID__).slice(0, 12),
    lastError: read(ERROR_KEY),
  };
}

export function bugReportSubject(page: string): string {
  return `${BUG_SUBJECT_PREFIX} ${page.trim() || "page not given"}`.slice(0, SUBJECT_LIMIT);
}

/** The person's words first, then the facts they would never have typed. */
export function bugReportDetails(whatHappened: string, page: string, context: BugReportContext): string {
  const attached = [
    "",
    "Attached automatically",
    `Page: ${page.trim() || "not given"}`,
    `Device: ${context.device}`,
    `App build: ${context.build}`,
    ...(context.lastError ? [`Last error: ${context.lastError}`] : []),
  ].join("\n");
  return `${whatHappened.trim().slice(0, DETAILS_LIMIT - attached.length - 1)}\n${attached}`;
}
