import { useQuery } from "@tanstack/react-query";

/**
 * apexResourcesHub — data layer for the in-app Training Hub.
 *
 * Reads the LIVE apex-resources.vercel.app content API (CORS is open:
 * access-control-allow-origin: *), so the hub renders whatever Sam's content
 * team publishes through the existing apex-resources admin portal — no more
 * hand-harvested static mirrors going stale (ResourcesLicensing.tsx froze at
 * 13 recordings on 2026-07-01 while the live library grew to 22).
 *
 * The API is the merged truth: it already contains the static seed items
 * (playbook, needs-quiz, scripts) plus everything added via the admin portal,
 * and hides drafts server-side via draftIds.
 */

export const HUB_ORIGIN = "https://apex-resources.vercel.app";

export interface HubPresenter {
  id: string;
  name: string;
  role: string;
  initials: string;
}

export interface HubRecording {
  id: string;
  presenter: string;
  title: string;
  topic: string;
  date: string;
  audio?: boolean;
  video?: string;
  desc?: string;
  duration?: string;
}

export interface HubQuizQuestion {
  q: string;
  options: string[];
  answer: number;
}

export interface HubCourseItem {
  id: string;
  kind: "lesson" | "quiz";
  title: string;
  media?: string;
  duration?: string;
  link?: string;
  blurb?: string;
  pass?: number;
  questions?: HubQuizQuestion[];
}

export interface HubCourseModule {
  title: string;
  items: HubCourseItem[];
}

export interface HubCourseInfo {
  instructor: string;
  instructorRole: string;
  level: string;
  learn: string[];
  modules: HubCourseModule[];
}

export type HubResourceType = "course" | "pdf" | "guide" | "video" | "training";

export interface HubResource {
  id: string;
  type: HubResourceType;
  title: string;
  desc: string;
  long?: string;
  date: string;
  meta?: string;
  cta?: string;
  url?: string;
  tags?: string[];
  duration?: string;
  featured?: boolean;
  isNew?: boolean;
  course?: HubCourseInfo;
}

export interface HubQuickLink {
  id?: string;
  label: string;
  sub: string;
  href: string;
}

export interface HubData {
  recordings: HubRecording[];
  presenters: HubPresenter[];
  resources: HubResource[];
  quickLinks: HubQuickLink[];
}

export interface HubTranscriptUtterance {
  startMs: number;
  speaker?: string;
  text: string;
}

export interface HubTranscript {
  status: string;
  text?: string;
  utterances?: HubTranscriptUtterance[];
}

/** Relative asset paths in the API (e.g. "assets/APEX_Agent_Playbook.pdf") are
 *  relative to the apex-resources origin — absolutize them so they open from
 *  galaxyfinancial.org. "#" means "no external URL" (courses) → null. */
export function absolutizeHubUrl(url: string | undefined): string | null {
  if (!url || url === "#") return null;
  if (/^https?:\/\//i.test(url)) return url;
  return `${HUB_ORIGIN}/${url.replace(/^\//, "")}`;
}

/** Normalize a Google Drive / YouTube link into an embeddable iframe src, or
 *  null if the URL is not on an allow-listed host.
 *
 *  FAILS CLOSED on purpose. The video/link fields come from a separate-origin
 *  content API edited behind a shared content-team password, so they are a
 *  lower-trust input than the authenticated agents who render them. Returning
 *  an unrecognized URL verbatim would make it the src of a live iframe inside
 *  the authenticated app — a stored-content-injection path to a framed
 *  phishing page. Unknown host = refuse to embed; the caller shows a
 *  "video unavailable" state instead.
 *
 *  Drive share links arrive in /view?usp=... form from the admin portal and
 *  must be rewritten to /preview to embed. YouTube goes through the
 *  privacy-enhanced nocookie host (matches the LazyYouTube convention). */
export function toHubEmbedUrl(src: string): string | null {
  const drive = src.match(/drive\.google\.com\/(?:file\/d\/|open\?id=)([^/?#&]+)/);
  if (drive) return `https://drive.google.com/file/d/${drive[1]}/preview`;
  const yt = src.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([A-Za-z0-9_-]{11})/);
  if (yt) return `https://www.youtube-nocookie.com/embed/${yt[1]}?rel=0`;
  return null;
}

/** Sandbox for hub media iframes. Deliberately omits allow-top-navigation
 *  (and its by-user-activation variant) so a framed page can never redirect
 *  the authenticated session. Drive /preview and YouTube embeds both play
 *  normally under this set. */
export const HUB_EMBED_SANDBOX = "allow-scripts allow-same-origin allow-presentation allow-popups";

export function hubCourseItems(course: HubCourseInfo): HubCourseItem[] {
  return course.modules.flatMap((m) => m.items);
}

/** The lesson a quiz covers: the nearest lesson before it, else the course's
 *  first lesson; null (back to the course page) when the course has none. */
export function hubReviewLessonId(items: HubCourseItem[], quizIndex: number): string | null {
  const before = items.slice(0, Math.max(0, quizIndex)).reverse().find((it) => it.kind === "lesson");
  return (before ?? items.find((it) => it.kind === "lesson"))?.id ?? null;
}

export function hubCourseCounts(course: HubCourseInfo): { lessons: number; quizzes: number } {
  const items = hubCourseItems(course);
  return {
    lessons: items.filter((it) => it.kind === "lesson").length,
    quizzes: items.filter((it) => it.kind === "quiz").length,
  };
}

/**
 * Links the content library still publishes that an agent cannot use (Sam, 2026-11-23: "it's asking for
 * passwords, I don't even have the password"): the library's own pages sit behind a password nobody holds,
 * and AgentLink was retired on 2026-11-10. Files under /assets/ on the same host are public and stay.
 */
export function isDeadEndLink(href: string): boolean {
  try {
    const u = new URL(href, HUB_ORIGIN);
    if (u.hostname === "agentlink.insuracloud.ai") return true;
    return u.origin === HUB_ORIGIN && !u.pathname.startsWith("/assets/");
  } catch {
    return true;
  }
}

/**
 * Which content-library quick links a viewer gets. Everyone loses retired tools
 * (ReadyMode, AgentLink, Quoter) and the link back to galaxyfinancial.org, the
 * site they are already on. Recruiting sheets, any Google Sheet and admin
 * portals are staff-only: the "Recruits Sheet" is open to anyone holding the
 * link and holds the live applicant intake (name, phone, email), which is not
 * agent training material.
 */
export function visibleHubQuickLinks(links: HubQuickLink[], opts: { isStaff: boolean }): HubQuickLink[] {
  return links.filter((l) => {
    if (!l?.href) return false;
    if (mentionsRetiredTool(l.label, l.sub, l.href)) return false;
    let url: URL;
    try {
      url = new URL(l.href, HUB_ORIGIN);
    } catch {
      return false;
    }
    if (/(^|\.)galaxyfinancial\.org$/i.test(url.hostname)) return false;
    const staffOnly =
      (/(^|\.)docs\.google\.com$/i.test(url.hostname) && url.pathname.startsWith("/spreadsheets")) ||
      /\/admin\/?$/i.test(url.pathname) ||
      /recruit|applicant/i.test(`${l.label} ${l.sub}`);
    return !staffOnly || opts.isStaff;
  });
}

/**
 * The agency rebranded Apex Financial → Galaxy Financial at the 2026-11-25 host
 * cutover, but the Training Hub's content API (apex-resources, edited behind a
 * content-team password nobody on the team now holds — Sam, 2026-11-23) still
 * serves the retired company name and the retired apex-financial.org website
 * link. Those render raw inside the authenticated Galaxy app, so an agent or
 * mentee sees a dead brand on a live revenue surface.
 *
 * Brand is Galaxy on every agent-facing surface (Sam, 2026-12-18), and the app
 * already teaches the doctrine as "the Galaxy Standard" (Help Center). So every
 * bare APEX/Apex word in hub DISPLAY text reads Galaxy too: the live API still
 * serves "APEX Mindset after Release", "the APEX Agent Playbook" and "the APEX
 * phone script". A word that is part of a host, path, file name or handle
 * (apex-resources.vercel.app, /APEX%20The..., APEX_Agent_Playbook.pdf) is left
 * alone, and url/link/href fields never pass through here.
 */
export function renameRetiredBrand<T extends string | undefined>(text: T): T {
  if (!text) return text;
  return text
    .replace(/\bApex Financial\b/gi, "Galaxy Financial")
    .replace(/\bApex Website\b/gi, "Galaxy Website")
    .replace(/\bapex\b/gi, (word: string, offset: number, whole: string) => {
      const before = whole.charAt(offset - 1);
      const after = whole.slice(offset + word.length, offset + word.length + 2);
      return /[/.@-]/.test(before) || /^[-.]\w/.test(after) ? word : "Galaxy";
    }) as T;
}

/** Library labels: the same Galaxy branding as every other hub display string. */
export function catalogBrand<T extends string | undefined>(text: T): T {
  return renameRetiredBrand(text);
}

export function rewriteRetiredHost<T extends string | undefined>(url: T): T {
  if (!url) return url;
  return url.replace(/apex-financial\.org/gi, "galaxyfinancial.org") as T;
}

/**
 * Tools the agency retired (Sam, 2026-12-18): AgentLink and its Quoter are gone,
 * and the ReadyMode dialer only imports calls now, so how-to lessons for any of
 * them teach a new hire something they will never use. The content API still
 * serves "Readymode Dialer Walkthrough" and "Agentlink and Quoter Walkthrough"
 * inside the Release Course, and its admin password is lost, so the hub drops
 * them at read time.
 */
const RETIRED_TOOL_RE = /ready\s*mode|agent\s*link|quoter|dialer|insuracloud/i;

export function mentionsRetiredTool(...texts: (string | undefined)[]): boolean {
  return texts.some((t) => !!t && RETIRED_TOOL_RE.test(t));
}

/** "13:52" or "1:02:10" to seconds; anything else (e.g. "1 hr") is null. */
function clockSeconds(d: string | undefined): number | null {
  const m = d?.trim().match(/^(?:(\d+):)?(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** Copy that says a course is "required" promises a gate that does not exist:
 *  training never gates login or deal posting (Sam, 2026-12-04). */
function softenRequiredCopy<T extends string | undefined>(text: T): T {
  if (!text) return text;
  return text
    .replace(/\byou are required to complete this course\b/gi, "take this course")
    .replace(/\bthis course must be completed before starting our live training\b/gi, "Start here before live training") as T;
}

function normalizeCourseBrand(course: HubCourseInfo): HubCourseInfo {
  return {
    ...course,
    learn: (Array.isArray(course.learn) ? course.learn : [])
      .filter((l) => !mentionsRetiredTool(l))
      .map((l) => renameRetiredBrand(l)),
    modules: (Array.isArray(course.modules) ? course.modules : [])
      .map((m) => ({
        ...m,
        title: renameRetiredBrand(m.title),
        items: (Array.isArray(m.items) ? m.items : [])
          .filter((it) => !mentionsRetiredTool(it.title, it.blurb))
          .map((it) => ({
            ...it,
            title: renameRetiredBrand(it.title),
            blurb: renameRetiredBrand(it.blurb),
            link: rewriteRetiredHost(it.link),
          })),
      }))
      .filter((m) => m.items.length > 0),
  };
}

/**
 * Rebrands a hub resource and, for a course, drops retired-tool lessons. When
 * lessons were dropped the published course length is no longer true, so it is
 * recomputed from the remaining lessons' clocks, or removed when any of them
 * has no readable clock.
 */
export function normalizeHubResource(r: HubResource): HubResource {
  const base: HubResource = {
    ...r,
    title: catalogBrand(r.title),
    desc: softenRequiredCopy(catalogBrand(r.desc)),
    long: softenRequiredCopy(renameRetiredBrand(r.long)),
    url: absolutizeHubUrl(rewriteRetiredHost(r.url)) ?? undefined,
  };
  if (!r.course) return base;
  const course = normalizeCourseBrand(r.course);
  const before = (Array.isArray(r.course.modules) ? r.course.modules : []).reduce(
    (n, m) => n + (Array.isArray(m.items) ? m.items.length : 0),
    0,
  );
  const kept = hubCourseItems(course);
  let duration = r.duration;
  if (kept.length !== before) {
    const lessons = kept.filter((it) => it.kind === "lesson");
    const secs = lessons.map((it) => clockSeconds(it.duration));
    duration =
      lessons.length > 0 && secs.every((s) => s != null)
        ? `${Math.max(1, Math.round(secs.reduce((a, s) => a + (s ?? 0), 0) / 60))}m`
        : undefined;
  }
  return { ...base, duration, course };
}

async function fetchHubData(): Promise<HubData> {
  const res = await fetch(`${HUB_ORIGIN}/api/data`);
  if (!res.ok) throw new Error(`apex-resources API returned ${res.status}`);
  const raw = await res.json();
  const recordings: HubRecording[] = (Array.isArray(raw?.recordings) ? raw.recordings : []).map(
    (r: HubRecording) => ({ ...r, title: renameRetiredBrand(r.title), desc: renameRetiredBrand(r.desc) }),
  );
  const presenters: HubPresenter[] = Array.isArray(raw?.presenters) ? raw.presenters : [];
  const resources: HubResource[] = (Array.isArray(raw?.resources) ? raw.resources : [])
    // A whole library item about a retired tool goes too; a course keeps its other lessons.
    .filter((r: HubResource) => r.type === "course" || !mentionsRetiredTool(r.title, r.desc))
    .map(normalizeHubResource)
    .filter((r: HubResource) => !r.course || hubCourseItems(r.course).length > 0);
  const quickLinks: HubQuickLink[] = (Array.isArray(raw?.quickLinks) ? raw.quickLinks : [])
    .map((l: HubQuickLink) => ({
      ...l,
      label: catalogBrand(l.label),
      sub: renameRetiredBrand(l.sub),
      href: rewriteRetiredHost(l.href),
    }))
    .filter((l: HubQuickLink) => l?.href && l.href !== "#" && !isDeadEndLink(l.href));
  return { recordings, presenters, resources, quickLinks };
}

async function fetchHubTranscripts(): Promise<Record<string, HubTranscript>> {
  const res = await fetch(`${HUB_ORIGIN}/api/transcripts`);
  if (!res.ok) throw new Error(`transcripts API returned ${res.status}`);
  const raw = await res.json();
  return raw && typeof raw === "object" ? raw : {};
}

export function useHubData(enabled = true) {
  return useQuery({
    queryKey: ["apex-resources-hub-data"],
    queryFn: fetchHubData,
    enabled,
    staleTime: 5 * 60 * 1000,
    retry: 2,
  });
}

/** ~1.5 MB payload — only fetched once a recording player actually opens
 *  (enabled flag), then cached for the session. */
export function useHubTranscripts(enabled: boolean) {
  return useQuery({
    queryKey: ["apex-resources-hub-transcripts"],
    queryFn: fetchHubTranscripts,
    staleTime: Infinity,
    enabled,
    retry: 1,
  });
}
