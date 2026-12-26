/**
 * How much of an agent's own lead list has a result (2026-12-25), counted only from the rows My Leads already
 * loaded through my_lead_bundles(). No request, no server number, nobody else's leads.
 *
 * "Has a result" means the lead's `status` is one of the seven outcomes an agent can tap (LEAD_STATUS_BUTTONS).
 * lead_bundle_items.status is CHECK-constrained to 'new' or those seven, and only a saved outcome moves it off
 * 'new': lead_bundle_item_log, my_lead_schedule_outcome, a follow-up saved with a callback time, or the assigned
 * dialer's outcome. `status_at` is deliberately not read: saving a follow-up note re-stamps it with no new result
 * and every later result overwrites it, so it cannot say how many leads got a result today.
 *
 * A lead under a contact hold (do not call, existing client, import review, invalid number, blocked) that has no
 * result is left out of the total and reported as `held`: its only enabled button is Do not call, and a bar that
 * could only fill by tapping it would be asking for the wrong tap. A held lead that already has a result counts.
 */
import { LEAD_STATUS_BUTTONS } from "@/lib/leadBundles";
import { holdLabels } from "@/lib/leadManagerFilters";

export interface LeadResultRow {
  status?: string | null;
  attrs?: Record<string, unknown> | null;
}

const RESULT_STATUSES: ReadonlySet<string> = new Set(LEAD_STATUS_BUTTONS.map((button) => button.key));

/** True when the status is a saved outcome; "new", empty and unknown statuses are not. */
export const hasLeadResult = (status: string | null | undefined): boolean => !!status && RESULT_STATUSES.has(status);

/** The contact hold on a lead's own flags, in words, or "" when there is none. My Leads shows these same words. */
export function contactHoldLabel(attrs: Record<string, unknown> | null | undefined): string {
  const flags = attrs && typeof attrs === "object" ? attrs : {};
  const labels = holdLabels({
    true_dnc: flags.true_dnc, dnc: flags.dnc, current_client: flags.current_client,
    import_review_required: flags.import_review_required, invalid_number: flags.invalid_number,
  });
  return labels.join(" · ") || (flags.blocked === true ? "Contact held" : "");
}

export interface LeadResultProgress {
  /** Leads in `total` whose status is a saved outcome. */
  withResult: number;
  /** Leads that have a result or can still get one. */
  total: number;
  /** Held leads with no result, left out of `total`. */
  held: number;
  /** Every counted lead has a result. Never true for an empty count. */
  complete: boolean;
}

export function leadResultProgress(rows: ReadonlyArray<LeadResultRow | null | undefined>): LeadResultProgress {
  let withResult = 0;
  let total = 0;
  let held = 0;
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    if (hasLeadResult(row.status)) {
      withResult += 1;
      total += 1;
    } else if (contactHoldLabel(row.attrs)) {
      held += 1;
    } else {
      total += 1;
    }
  }
  return { withResult, total, held, complete: total > 0 && withResult === total };
}

/** The words after the count: "of 12 leads have a result", with the noun and verb agreeing. */
export function leadResultTail(progress: LeadResultProgress): string {
  const noun = progress.total === 1 ? "lead" : "leads";
  const verb = progress.withResult === 1 || progress.total === 1 ? "has" : "have";
  return ` of ${progress.total} ${noun} ${verb} a result`;
}

/** The strip's sentence, also its progress bar's text alternative. "" when there is nothing to count. */
export function leadResultLabel(progress: LeadResultProgress): string {
  if (progress.total === 0) return "";
  const held = progress.held > 0 ? ` · ${progress.held} held` : "";
  if (progress.complete) {
    return `${progress.total === 1 ? "Your 1 lead has" : `All ${progress.total} leads have`} a result${held}`;
  }
  return `${progress.withResult}${leadResultTail(progress)}${held}`;
}

/** What the strip last saw: whether the list was complete (null before a first count) and the saves seen then. */
export interface ClearWatch {
  complete: boolean | null;
  saves: number;
}

export const CLEAR_WATCH_START: ClearWatch = { complete: null, saves: 0 };

/**
 * One look at the list after its rows changed. `fire` is true only when the list was seen incomplete, is complete
 * now, and a result was saved on this page since that look. So: never on the first look (page load, or a list that
 * was already complete), never twice for one clear, and never for a list that completed because a lead was taken
 * away. `saves` counts the results saved on this page during this visit.
 */
export function observeListClear(prev: ClearWatch, progress: LeadResultProgress, saves: number): { next: ClearWatch; fire: boolean } {
  const fire = prev.complete === false && progress.complete && saves > prev.saves;
  return { next: { complete: progress.total > 0 ? progress.complete : null, saves }, fire };
}
