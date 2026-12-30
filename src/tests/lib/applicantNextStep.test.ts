import { describe, expect, it } from "vitest";
import { applicantNextStep, fillApplicantMessage, type ApplicantStageRow } from "@/lib/applicantNextStep";

const row = (over: Partial<ApplicantStageRow>): ApplicantStageRow => ({
  stage_key: "applied", stage_display_name: "Applied", next_action_label: "Start", next_action_url: null,
  days_in_stage: 3, first_name: "Dana", candidate_message_template: null, ...over,
});

describe("applicantNextStep", () => {
  it("fills the name and drops the part of the text message that carries a link", () => {
    expect(fillApplicantMessage(
      "{{first_name}}, you're licensed, so the next step is a 15-minute call with Sam. Pick a time: https://x.org/a?b={{application_id}} Questions first? Call: https://x.org/q",
      { firstName: "Dana" },
    )).toBe("Dana, you're licensed, so the next step is a 15-minute call with Sam.");
  });
  it("reads well with no name and keeps $ in a name literal", () => {
    expect(fillApplicantMessage("{{first_name}}, you passed your exam.", {})).toBe("You passed your exam.");
    expect(fillApplicantMessage("{{first_name}}, hi.", { firstName: "$& Al" })).toBe("$& Al, hi.");
  });
  it("counts whole days and hides the line when the count is not usable", () => {
    const t = "{{first_name}}, you are {{days_in_stage}} days into the course.";
    expect(fillApplicantMessage(t, { firstName: "Dana", daysInStage: 8.19 })).toBe("Dana, you are 8 days into the course.");
    expect(fillApplicantMessage(t, { firstName: "Dana", daysInStage: 1.2 })).toBe("Dana, you are 1 day into the course.");
    expect(fillApplicantMessage(t, { firstName: "Dana", daysInStage: 0.1 })).toBeNull();
    expect(fillApplicantMessage(t, { firstName: "Dana", daysInStage: -1.8 })).toBeNull();
  });
  it("never shows a placeholder it cannot fill", () => {
    expect(fillApplicantMessage("{{first_name}}, your seminar is {{seminar_date}}.", { firstName: "Dana" })).toBeNull();
    expect(fillApplicantMessage("{{first_name}}, start here: {{next_action_url}}", { firstName: "Dana" })).toBeNull();
  });
  it("does not give applicants the staff instruction for a booked call", () => {
    const base = { stage_key: "call_booked", next_action_label: "Take the call, then record the outcome", candidate_message_template: "{{first_name}}, your call is booked." };
    const before = applicantNextStep(row({ ...base, days_in_stage: -1.8 }));
    const after = applicantNextStep(row({ ...base, days_in_stage: 22 }));
    expect(before?.message).toBe("Dana, your call is booked.");
    expect(after?.message).toBeNull();
    expect(`${before?.label} ${after?.label}`).not.toMatch(/record the outcome/i);
  });
  it("shows no card for a closed application or a missing row", () => {
    expect(applicantNextStep(row({ stage_key: "closed_lost", candidate_message_template: "This applicant has been closed." }))).toBeNull();
    expect(applicantNextStep(null)).toBeNull();
  });
});
