/**
 * What an applicant reads on their own status page.
 *
 * The stage table is written for staff and for text messages: its messages carry
 * {{placeholders}} and bare links, and one action label tells staff to record an
 * outcome. This turns a row into words meant for the applicant, or null when
 * there is no next step to show them.
 */
export interface ApplicantStageRow {
  stage_key: string;
  stage_display_name: string;
  next_action_label: string | null;
  next_action_url: string | null;
  days_in_stage: number | null;
  first_name?: string | null;
  candidate_message_template: string | null;
}

export interface ApplicantNextStep {
  title: string;
  label: string | null;
  message: string | null;
  url: string | null;
}

/** Fill the template, dropping everything from the first sentence with a link: the card has a button. */
export function fillApplicantMessage(
  template: string | null | undefined,
  values: { firstName?: string | null; daysInStage?: number | null },
): string | null {
  if (!template) return null;
  const sentences = template.trim().split(/(?<=[.!?])\s+/);
  const linkAt = sentences.findIndex((s) => /https?:\/\/|\{\{\s*\w*url\s*\}\}/i.test(s));
  let text = (linkAt === -1 ? sentences : sentences.slice(0, linkAt)).join(" ");

  const firstName = values.firstName?.trim();
  text = firstName
    ? text.replace(/\{\{\s*first_name\s*\}\}/g, () => firstName)
    : text.replace(/^\{\{\s*first_name\s*\}\},\s*(\S)/, (_, c: string) => c.toUpperCase());

  const days = values.daysInStage;
  if (typeof days === "number" && Number.isFinite(days) && days >= 1) {
    const whole = Math.floor(days);
    text = text
      .replace(/\{\{\s*days_in_stage\s*\}\} days\b/g, `${whole} ${whole === 1 ? "day" : "days"}`)
      .replace(/\{\{\s*days_in_stage\s*\}\}/g, String(whole));
  }

  // Never show a placeholder we could not fill.
  return text && !text.includes("{{") ? text : null;
}

export function applicantNextStep(row: ApplicantStageRow | null | undefined): ApplicantNextStep | null {
  if (!row?.stage_display_name || row.stage_key === "closed_lost") return null;

  if (row.stage_key === "call_booked") {
    // This stage starts at the call time, so it is negative until the call.
    const upcoming = typeof row.days_in_stage === "number" && row.days_in_stage < 0;
    return upcoming
      ? {
          title: "Call Booked",
          label: "Answer your phone at the time you booked",
          message: fillApplicantMessage(row.candidate_message_template, { firstName: row.first_name }),
          url: row.next_action_url,
        }
      : {
          title: "Your call",
          label: "Your booked call time has passed. If you missed each other, send a question below.",
          message: null,
          url: row.next_action_url,
        };
  }

  return {
    title: row.stage_display_name,
    label: row.next_action_label,
    message: fillApplicantMessage(row.candidate_message_template, {
      firstName: row.first_name,
      daysInStage: row.days_in_stage,
    }),
    url: row.next_action_url,
  };
}
