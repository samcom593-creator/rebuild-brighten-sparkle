/**
 * Where a stuck agent taps instead of being told to "ask your manager" (MP-316, 2026-12-25).
 *
 * Every link opens the existing Support Desk (/dashboard/help?tab=desk, apex_submit_support_request), which
 * files a tracked request and notifies the owner and admins. `need` only picks the area and a starting subject
 * on the form, so the agent does not have to; the agent can still change both. It grants nothing and changes
 * nobody's access. The subject never comes from the URL as free text: only these fixed needs are read.
 */
export const HELP_NEEDS = {
  "leads-access": { category: "account_access", subject: "I need Leads access" },
  "leads-paused": { category: "account_access", subject: "My leads are paused" },
  "new-numbers-paused": { category: "account_access", subject: "My new leads are paused for review" },
  licensing: { category: "licensing_training", subject: "I need help getting my license" },
  "course-login": { category: "licensing_training", subject: "My course login email did not come" },
  "quiz-reset": { category: "licensing_training", subject: "Please reset my quiz so I can retake it" },
  "training-account": { category: "account_access", subject: "My training account needs a fix" },
} as const;

export type HelpNeed = keyof typeof HELP_NEEDS;

/** The Support Desk link for one need. */
export function helpRequestHref(need: HelpNeed): string {
  return `/dashboard/help?tab=desk&need=${need}`;
}

/** The area and subject to start the form with, or null for an unknown or missing need. */
export function helpRequestPrefill(need: string | null | undefined): { category: string; subject: string } | null {
  if (!need || !Object.prototype.hasOwnProperty.call(HELP_NEEDS, need)) return null;
  return { ...HELP_NEEDS[need as HelpNeed] };
}
