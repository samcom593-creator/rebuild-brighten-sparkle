/**
 * MP-304 · Contracting downlines (the Ethos lane) — client side.
 *
 * Everything here calls the contracting-downline edge function; the database owns every verdict
 * (submit_downline_contracting), every cap (the manager's own level) and every default (60% = Level 12,
 * "6 Month Advance"). This file formats, parses a spreadsheet paste, and reads responses. It invents nothing.
 */
import { supabase } from "@/integrations/supabase/client";

// Sam, 2026-11-23: comp is shown and written as a PERCENT ("60%"); the Ethos "Level N" is internal vocabulary only.
export const ETHOS_LEVELS: ReadonlyArray<{ pct: number; level: string }> = Array.from({ length: 16 }, (_, i) => ({ pct: 60 + i * 5, level: `Level ${12 + i}` }));
export const pctLabel = (pct: number | null | undefined): string => (pct == null || !Number.isFinite(Number(pct)) ? "60%" : `${Number(pct)}%`);
export const ADVANCE_TIER = "6 Month Advance";
export const MGN_DEFAULT = "https://mgnagenthub.com/dashboard";

export type DownlineRow = {
  row_key?: string;
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  npn: string;
  comp_pct?: number | null;
  request_type?: "contracting" | "transfer";
  license_attested?: boolean;
  eo_attested?: boolean;
  confirm_downgrade?: boolean;
  confirm_near_duplicate?: boolean;
  reason?: string;
  upline_agent_id?: string | null;
  roster_agent_id?: string;
  /** Free comment from the hiring agent (Sam, 2026-12-08); rides on the approval record, 500 chars. */
  note?: string;
};

export type VerdictCode = "ok" | "needs_fix" | "would_downgrade_comp" | "npn_near_duplicate" | "npn_belongs_to_other_team" | "email_belongs_to_other" | "ambiguous_upline" | "error";

export type Verdict = {
  row_key?: string;
  ok: boolean;
  verdict: VerdictCode;
  field?: string | null;
  message?: string;
  suggestion?: string | null;
  matches?: Array<{ kind?: string; display: string; npn: string }>;
  current_pct?: number; proposed_pct?: number; cap_pct?: number;
  existing_agent_id?: string | null; existing_name?: string | null; existing_pct?: number | null;
  upline_id?: string; upline_name?: string; sub_agency?: string;
  comp_pct?: number; level?: string; advance?: string; request_type?: string;
  email?: string; phone?: string; npn?: string;
  review?: Array<{ code: string; message: string }>;
  intake_id?: string; agent_id?: string | null; delivery?: string; provisioned?: boolean; provision_error?: string | null;
  dry_run?: boolean;
};

export const VERDICT_COPY: Record<VerdictCode, { label: string; tone: "ok" | "warn" | "block" }> = {
  ok: { label: "Ready", tone: "ok" },
  needs_fix: { label: "Needs a fix", tone: "warn" },
  would_downgrade_comp: { label: "Would lower comp", tone: "block" },
  npn_near_duplicate: { label: "NPN one digit from an existing one", tone: "block" },
  npn_belongs_to_other_team: { label: "NPN is on another team", tone: "block" },
  email_belongs_to_other: { label: "Email belongs to someone else", tone: "block" },
  ambiguous_upline: { label: "Upline not resolved", tone: "block" },
  error: { label: "Could not check", tone: "block" },
};

export type Actor = {
  ok: boolean; error?: string;
  user_id?: string; agent_id?: string | null; display_name?: string | null; is_admin?: boolean; is_manager?: boolean;
  ref_slug?: string | null; npn?: string | null;
  cap_pct?: number | null; cap_level?: string | null; default_pct?: number; default_level?: string; advance_tier?: string;
  sub_agency_label?: string | null; mgn_url?: string | null; join_path?: string | null; writes_enabled?: boolean;
};

export type BoardRow = {
  agent_id: string | null; intake_id: string | null; display_name: string; first_name: string | null; last_name: string | null;
  email: string | null; phone: string | null; npn: string | null; agent_status: string; manager_id: string | null; manager_name: string | null;
  comp_pct: number | null; comp_source: string | null; ethos_level: string | null;
  intake_status: string | null; ethos_state: string | null; ethos_note: string | null; ethos_delivered_at: string | null;
  on_sheet: boolean; sheet_level: string | null; sheet_sub_agency: string | null; sheet_row: number | null;
  /** The NPN a licensed hire typed on their own application. Sent only while no NPN is on file; a leader checks it. */
  application_npn?: string | null;
  ethos_listed?: boolean; licensed_once?: boolean; galaxy_profile_ok?: boolean; hub_id?: string | null; hub_status?: string | null; hub_checked_at?: string | null; release_carriers?: string[] | null;
  last_update_status: string | null; last_update_at: string | null;
};

type FnResult<T> = { data: T | null; error: string | null; status: number };

async function call<T>(body: Record<string, unknown>, signal?: AbortSignal): Promise<FnResult<T>> {
  const { data, error } = await supabase.functions.invoke("contracting-downline", { body, ...(signal ? { signal } : {}) });
  if (error) {
    // FunctionsHttpError.context is the raw Response; read the body or every refusal reads "non-2xx".
    const ctx = (error as { context?: Response })?.context;
    let parsed: Record<string, unknown> | null = null;
    if (ctx && typeof ctx.clone === "function") {
      try { parsed = (await ctx.clone().json()) as Record<string, unknown>; } catch { // empty-catch-allow:jsonparse-fallback
        parsed = null;
      }
    }
    if (parsed && typeof parsed === "object") {
      // Shared errorResponse sends { error: { message, code } }; String() of that object read "[object Object]".
      const raw = parsed.error ?? parsed.message;
      const nested = raw && typeof raw === "object" ? (raw as { message?: unknown }).message : raw;
      return { data: parsed as T, error: String(nested ?? error.message), status: ctx?.status ?? 400 };
    }
    return { data: null, error: error.message ?? "Request failed", status: ctx?.status ?? 0 };
  }
  return { data: (data ?? null) as T, error: null, status: 200 };
}

export const contractingDownlines = {
  resolve: (slug: string, signal?: AbortSignal) => call<{ ok: boolean; manager_name?: string; sub_agency?: string; redirect_host?: string; custom_link?: boolean; error?: string }>({ action: "resolve", slug }, signal),
  join: (slug: string, fields: Record<string, unknown>) => call<Verdict & { redirect_url?: string; parked?: boolean; next?: string; manager_name?: string }>({ action: "join", slug, ...fields }),
  actor: () => call<Actor>({ action: "actor" }),
  verdict: (rows: DownlineRow[]) => call<{ ok: boolean; results: Verdict[]; total: number; written: number; held: number }>({ action: "verdict", rows }),
  submit: (rows: DownlineRow[]) => call<{ ok: boolean; results: Verdict[]; total: number; written: number; held: number }>({ action: "submit", rows }),
  update: (payload: Record<string, unknown>) => call<{ ok: boolean; field?: string; message?: string; suggestion?: string; update_id?: string | null; changes?: string[]; queued?: boolean; level?: string | null }>({ action: "update", ...payload }),
  setMgnLink: (url: string) => call<{ ok: boolean; url?: string | null; join_path?: string; error?: string; field?: string }>({ action: "mgn_link", url }),
  confirmHub: (agent_id: string, hub_id: string, status: string) => call<{ ok: boolean }>({ action: "confirm_hub", agent_id, hub_id, status }),
  downlines: () => call<{ ok: boolean; rows: BoardRow[] }>({ action: "downlines" }),
  refreshSheet: () => call<{ ok: boolean; refreshed: boolean; mirror_at?: string; note?: string }>({ action: "refresh_sheet" }),
};

// ── Spreadsheet paste → rows ────────────────────────────────────────────────────────────────────
//
// Accepts what a manager copies out of a sheet (tab-separated) or a CSV export. The header row is matched by
// meaning, not position, so "NPN", "Agent NPN", "National Producer Number" all land in the same column. Columns
// that are not understood are ignored and reported, never guessed into a field.

const HEADER_ALIASES: Array<[keyof DownlineRow, RegExp]> = [
  ["first_name", /^(agent\s*)?(first|given)(\s*name)?(\s*\(as appears on license\))?$/i],
  ["last_name", /^(agent\s*)?(last|sur|family)(\s*name)?(\s*\(as appears on license\))?$/i],
  ["email", /^(agent\s*)?e-?mail(\s*address)?$/i],
  ["phone", /^(agent\s*)?(mobile|phone|cell)(\s*number)?$/i],
  ["npn", /^(agent\s*)?(npn|national producer number)$/i],
  ["comp_pct", /^(comp(ensation)?|commission)(\s*(level|%|pct|percent))?$/i],
  ["request_type", /^(request\s*type|type)$/i],
];

export type ParsedGrid = { rows: DownlineRow[]; ignoredHeaders: string[]; delimiter: "\t" | ","; header: string[] };

function splitLine(line: string, delimiter: "\t" | ","): string[] {
  if (delimiter === "\t") return line.split("\t").map((c) => c.trim());
  const out: string[] = []; let cur = ""; let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') { if (q && line[i + 1] === '"') { cur += '"'; i++; } else q = !q; continue; }
    if (ch === "," && !q) { out.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  out.push(cur.trim());
  return out;
}

/** "Level 14" → 70; "70%" → 70; "70" → 70; blank → null (the server applies the default). */
export function parseCompCell(raw: string | undefined): number | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const lvl = /^level\s*(\d{1,2})$/i.exec(s);
  if (lvl) return 60 + (Number(lvl[1]) - 12) * 5;
  const n = Number(s.replace(/%$/, "").trim());
  return Number.isFinite(n) ? n : null;
}

export function parseGrid(text: string): ParsedGrid {
  const lines = text.replace(/\r\n?/g, "\n").split("\n").filter((l) => l.trim() !== "");
  if (!lines.length) return { rows: [], ignoredHeaders: [], delimiter: "\t", header: [] };
  const delimiter: "\t" | "," = lines[0].includes("\t") ? "\t" : ",";
  const header = splitLine(lines[0], delimiter);
  const map: Array<keyof DownlineRow | null> = header.map((h) => HEADER_ALIASES.find(([, re]) => re.test(h.trim()))?.[0] ?? null);
  const ignoredHeaders = header.filter((_, i) => map[i] === null && header[i].trim() !== "");
  const rows: DownlineRow[] = [];
  for (let li = 1; li < lines.length; li++) {
    const cells = splitLine(lines[li], delimiter);
    const r: DownlineRow = { row_key: String(li), first_name: "", last_name: "", email: "", phone: "", npn: "" };
    cells.forEach((c, i) => {
      const k = map[i]; if (!k) return;
      if (k === "comp_pct") r.comp_pct = parseCompCell(c);
      else if (k === "request_type") r.request_type = /transfer/i.test(c) ? "transfer" : "contracting";
      else (r as Record<string, unknown>)[k] = c;
    });
    if (r.first_name || r.last_name || r.email || r.npn) rows.push(r);
  }
  return { rows, ignoredHeaders, delimiter, header };
}

export function levelFor(pct: number | null | undefined): string {
  const n = Number(pct);
  if (!Number.isFinite(n)) return "Level 12";
  return `Level ${Math.min(27, Math.max(12, 12 + Math.round((n - 60) / 5)))}`;
}

// ── One plain stage per person (MP-304 "Grow my team") ──────────────────────────────────────────
export type DownlineStage = { key: "login_pending" | "licensing" | "npn_missing" | "ready" | "adding" | "held" | "on_sheet"; label: string; tone: "ok" | "pending" | "warn" | "muted"; hint: string };

/** Ordered so a manager reads the row left to right as a journey; the board sorts on `order`. */
export const STAGE_ORDER: Record<DownlineStage["key"], number> = { held: 0, npn_missing: 1, ready: 2, login_pending: 3, adding: 4, licensing: 5, on_sheet: 6 };

/** Said once above the board (it was repeated on all 86 "ready" rows, 12-11), and still the row's hint. */
export const READY_HINT = "Confirm the current life license and identity before adding the request. An NPN alone does not verify eligibility.";

/** A delivery note that names a server setting (e.g. a function secret) is for engineers, not the board. */
const SETTING_NAME = /\b[A-Z][A-Z0-9]*_[A-Z0-9_]{2,}\b/;
export function plainNote(note: string | null | undefined): string | null {
  if (!note) return null;
  return SETTING_NAME.test(note) ? "Sheet delivery was switched off when this was sent, so it never reached MGN's sheet." : note;
}

export function downlineStage(r: Pick<BoardRow, "agent_status" | "npn" | "on_sheet" | "ethos_state" | "ethos_note" | "licensed_once" | "application_npn">): DownlineStage {
  if (r.ethos_state === "manual_review" || r.ethos_state === "failed" || r.ethos_state === "not_configured") return { key: "held", label: "Submission needs attention", tone: "warn", hint: plainNote(r.ethos_note) ?? (r.ethos_state === "not_configured" ? "Sheet delivery is not configured. An admin must restore it." : "Review the delivery receipt before retrying.") };
  if (r.on_sheet) return { key: "on_sheet", label: "Submission on MGN's sheet", tone: "pending", hint: "Sheet receipt verified. Carrier approval still needs its own confirmation." };
  if (r.ethos_state === "delivered" || r.ethos_state === "accepted") return { key: "adding", label: "Submission received", tone: "pending", hint: "Delivery has a receipt; refresh the sheet to reconcile it. Carrier approval is not confirmed here." };
  if (r.agent_status === "intake_only") return { key: "login_pending", label: "Joined — login not made", tone: "warn", hint: "Their details are saved; an admin finishes the login." };
  // Licensed with no NPN on file is our gap, not a licensing step: their Ethos request cannot start until it is saved.
  if (!r.npn && r.licensed_once) return { key: "npn_missing", label: "Licensed, NPN missing", tone: "warn", hint: r.application_npn
    ? `Their application says ${r.application_npn}. Check it at nipr.com, then save it. Their Ethos request cannot start without it.`
    : "Ask them for their NPN, then save it. Their Ethos request cannot start without it." };
  if (!r.npn) return { key: "licensing", label: "Getting licensed", tone: "muted", hint: "When they have an NPN they open your Join link again." };
  if (r.ethos_state === "queued" || r.ethos_state === "attempting") return { key: "adding", label: "Queued for MGN's sheet", tone: "pending", hint: plainNote(r.ethos_note) ?? "Waiting for a verified sheet receipt. This is not carrier approval." };
  return { key: "ready", label: "NPN on file — review before submission", tone: "warn", hint: READY_HINT };
}
