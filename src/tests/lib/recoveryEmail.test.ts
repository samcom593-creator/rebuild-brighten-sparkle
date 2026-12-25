import { describe, expect, it } from "vitest";
import { recoveryEmailText, recoveryLink, recruiterSlug } from "../../../supabase/functions/instagram-dm-nudge/recovery-email";

const ID = "11111111-2222-4333-8444-555555555555";
const params = (form: Record<string, unknown> | null) => Object.fromEntries(new URL(recoveryLink(ID, form)).searchParams);

describe("application recovery email", () => {
  it("reopens the saved answers and keeps the agent and platform the applicant came from", () => {
    expect(params({ utmSource: "snapchat", utmMedium: "social", firstLandingUrl: "/r/some-agent-957597?utm_source=snapchat&utm_medium=social" }))
      .toEqual({ resume: ID, ref: "some-agent-957597", utm_source: "snapchat", utm_medium: "social" });
  });

  it("reads the recruiter from ?ref= and prefers the slug saved with the form", () => {
    expect(recruiterSlug({ firstLandingUrl: "/apply?ref=AGENT01&utm_source=youtube" })).toBe("AGENT01");
    expect(recruiterSlug({ refSlug: "later-agent", firstLandingUrl: "/r/first-agent" })).toBe("later-agent");
  });

  it.each([null, {}, { firstLandingUrl: "/apply" }, { firstLandingUrl: "/r/bad%20slug" }, { firstLandingUrl: "http://[" }])(
    "adds no recruiter when none is known: %j", (form) => expect(recruiterSlug(form)).toBeNull());

  it("never guesses Instagram for an unknown source", () => {
    expect(params({ utmSource: null })).toEqual({ resume: ID, utm_source: "email", utm_medium: "recovery" });
  });

  it("says ig only to people who came from Instagram", () => {
    expect(recoveryEmailText("Ann", { utmSource: "ig" }, "L")).toContain("yo Ann, it's sam from ig.");
    expect(recoveryEmailText(null, { utmSource: "snapchat", instagramHandle: "x" }, "L")).toContain("yo, it's sam from galaxy.");
  });
});
