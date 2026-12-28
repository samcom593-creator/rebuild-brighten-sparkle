/**
 * The Keep card (MP-316 part 1): what public.keep_card() answers, checked field by field.
 *
 * One server call per user. The server decides everything a hire reads here: the next step, where they
 * stand, their person and their request. This file only checks the shape, so a malformed answer hides the
 * card (Home then renders what it rendered before) instead of showing half a card.
 *
 * Pure: no React, no Supabase. src/hooks/useKeepCard.ts makes the call.
 */
import { addDaysKey, phoenixDay } from "@/lib/brand";

export const KEEP_CARD_QUERY_KEY = ["keep-card"] as const;

export type KeepNextKind = "slack" | "pick_state" | "link" | "wait" | "help";

export interface KeepNext {
  key: string;
  kind: KeepNextKind;
  line: string;
  button: string | null;
  url: string | null;
  helpCategory: string | null;
  helpSubject: string | null;
  noComputer: boolean;
}

export interface KeepStep { key: string; label: string; done: boolean; optional: boolean }

export interface KeepRequest {
  id: string;
  subject: string;
  open: boolean;
  sentOn: string | null;
  answeredOn: string | null;
  answer: string | null;
}

export interface KeepCardData {
  mode: "card" | "line";
  firstName: string | null;
  licensed: boolean;
  state: string | null;
  next: KeepNext | null;
  today: { line: string; button: string | null; url: string | null } | null;
  steps: KeepStep[];
  /** system_settings.team_huddle as stored; src/lib/teamHuddle.ts parses it. */
  huddle: unknown;
  slackUrl: string | null;
  inSlack: boolean;
  personFirstName: string | null;
  request: KeepRequest | null;
}

const KINDS: readonly KeepNextKind[] = ["slack", "pick_state", "link", "wait", "help"];
const text = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** Only an in-app path or an https link is ever turned into a button. */
export function safeKeepUrl(v: unknown): string | null {
  const s = text(v);
  if (!s) return null;
  if (s.startsWith("/") && !s.startsWith("//")) return s;
  try {
    const u = new URL(s);
    return u.protocol === "https:" && !u.username && !u.password ? s : null;
  } catch {
    return null;
  }
}

/** The card to show, or null when the server says no card or the answer is malformed. */
export function parseKeepCard(raw: unknown): KeepCardData | null {
  const o = obj(raw);
  if (!o || o.show !== true) return null;
  if (!Array.isArray(o.steps) || o.steps.length === 0) return null;

  const steps: KeepStep[] = [];
  for (const s of o.steps) {
    const so = obj(s);
    const key = text(so?.key);
    const label = text(so?.label);
    if (!so || !key || !label || typeof so.done !== "boolean") return null;
    steps.push({ key, label, done: so.done, optional: so.optional === true });
  }

  let next: KeepNext | null = null;
  const no = obj(o.next);
  if (no) {
    const key = text(no.key);
    const line = text(no.line);
    const kind = KINDS.find((k) => k === no.kind);
    if (!key || !line || !kind) return null;
    next = {
      key, kind, line,
      button: text(no.button),
      url: safeKeepUrl(no.url),
      helpCategory: text(no.help_category),
      helpSubject: text(no.help_subject),
      noComputer: no.no_computer === true,
    };
  }

  const to = obj(o.today);
  const todayLine = text(to?.line);
  const ro = obj(o.request);
  const requestId = text(ro?.id);
  const requestSubject = text(ro?.subject);
  const po = obj(o.person);

  return {
    mode: o.mode === "line" ? "line" : "card",
    firstName: text(o.first_name),
    licensed: o.licensed === true,
    state: text(o.state),
    next,
    today: to && todayLine ? { line: todayLine, button: text(to.button), url: safeKeepUrl(to.url) } : null,
    steps,
    huddle: o.huddle ?? null,
    slackUrl: safeKeepUrl(o.slack_url),
    inSlack: o.in_slack === true,
    personFirstName: text(po?.first_name),
    request: ro && requestId && requestSubject ? {
      id: requestId, subject: requestSubject, open: ro.open === true,
      sentOn: text(ro.sent_on), answeredOn: text(ro.answered_on), answer: text(ro.answer),
    } : null,
  };
}

/** The 50 states and DC, for "Pick your state". */
export const KEEP_STATES = ["AL","AK","AZ","AR","CA","CO","CT","DE","DC","FL","GA","HI","ID","IL","IN","IA","KS","KY","LA","ME","MD","MA","MI","MN","MS",
  "MO","MT","NE","NV","NH","NJ","NM","NY","NC","ND","OH","OK","OR","PA","RI","SC","SD","TN","TX","UT","VT","VA","WA","WV","WI","WY"] as const;

/** The exam days public.keep_self_report() accepts: today in Phoenix through 365 days out, as YYYY-MM-DD. */
export function keepExamDateRange(now: Date = new Date()): { min: string; max: string } {
  const min = phoenixDay(now);
  return { min, max: addDaysKey(min, 365) };
}
