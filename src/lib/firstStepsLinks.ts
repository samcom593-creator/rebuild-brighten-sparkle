/**
 * The first-steps links a manager sends a new hire from My Team (2026-11-26, Sam: "make it easy for me to send
 * over links such as the Discord link or anything like that").
 *
 * Pure: the text is built here so it can be tested; src/hooks/useFirstStepLinks.ts reads the two settings
 * and src/components/team/TeamList.tsx (SendLinksMenu) texts, emails or copies the result.
 *
 * 2026-12-19: the "Book your call with Sam" line is gone. Sam ended onboarding calls on 2026-12-09 and
 * /booking/onboarding-call now opens the onboarding video, so the line promised a call and delivered a video.
 * Discord stays (Sam, 2026-11-26).
 */

/**
 * The course link the hired first-steps email sends (supabase/functions/send-agent-onboarding-email/reminders.ts,
 * FIELD_COURSE_URL). Repeated here by hand because the edge function cannot be imported into the app bundle.
 */
export const FIELD_COURSE_URL = "https://galaxyfinancial.org/dashboard/training/sales-course";

/** The system_settings keys the other two links live under: the same keys the onboarding email reads. */
export const FIRST_STEP_LINK_KEYS = {
  discord: "discord_invite_url",
  slack: "slack_community_invite_url",
} as const;

export interface FirstStepLinks {
  /** Each is "" when the setting is not set, and the text then leaves that line out. */
  slack: string;
  discord: string;
}

export type FirstStepLinkKey = "training" | "slack" | "discord";

/** The two links from system_settings rows, trimmed; a key that is not set reads "". */
export function firstStepLinksFromSettings(rows: ReadonlyArray<{ key: string | null; value: unknown }>): FirstStepLinks {
  const map = new Map(rows.map((r) => [r.key ?? "", String(r.value ?? "").trim()] as const));
  return {
    slack: map.get(FIRST_STEP_LINK_KEYS.slack) ?? "",
    discord: map.get(FIRST_STEP_LINK_KEYS.discord) ?? "",
  };
}

/** The daily huddle, as the Google Calendar series has it (Sam, 2026-12-18). */
export const TEAM_HUDDLE_LINE = "Team huddle: 10:00 AM Central, weekdays, in Slack, camera on.";

/** The first word of a name, or "" when no name is on file. */
export function firstNameOf(fullName: string | null | undefined): string {
  return (fullName ?? "").trim().split(/\s+/).filter(Boolean)[0] ?? "";
}

/** The lines the text will carry, in order, by name, so the menu can say what is included. */
export function firstStepsLinkLines(links: Partial<FirstStepLinks> | null | undefined): Array<{ key: FirstStepLinkKey; label: string; url: string }> {
  const lines: Array<{ key: FirstStepLinkKey; label: string; url: string }> = [
    { key: "training", label: "Training videos", url: FIELD_COURSE_URL },
    { key: "slack", label: "Slack", url: (links?.slack ?? "").trim() },
    { key: "discord", label: "Discord", url: (links?.discord ?? "").trim() },
  ];
  return lines.filter((l) => l.url);
}

/**
 * The plain-text message: a greeting, one line per link that is set, and a sign-off. No markdown, so it reads
 * the same in a text, a DM or an email body. A link that is not set is left out rather than printed blank.
 */
export function buildFirstStepsText(firstName: string | null | undefined, links: Partial<FirstStepLinks> | null | undefined): string {
  const name = (firstName ?? "").trim();
  const greeting = name ? `Hey ${name}, your first steps at Galaxy:` : "Hey there, your first steps at Galaxy:";
  const lines = firstStepsLinkLines(links);
  const body = lines.map((l) => `${l.label}: ${l.url}`);
  // The daily huddle lives in Slack, so it is only worth saying when the Slack link is in the text.
  const huddle = lines.some((l) => l.key === "slack") ? [TEAM_HUDDLE_LINE] : [];
  return [greeting, ...body, ...huddle, "Reply here if anything is stuck. Sam"].join("\n");
}
