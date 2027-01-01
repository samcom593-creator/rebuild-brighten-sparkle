/**
 * First screen of /apply: what this is, how it pays, who sent you, how long it takes.
 *
 * Agents share galaxyfinancial.org/r/<code>, which lands straight on the form. Until
 * 2026-12-17 that screen said only "Personal Information", so a visitor from a bio link
 * was asked for a name and phone number before being told what the job was. Over the 28
 * days before this, 5 of 135 agent-link visitors from Instagram and Facebook finished.
 *
 * Every claim here is already published on the careers pages. No income figures. The
 * three minutes is measured: the median finished application took 160 seconds.
 *
 * Someone who answered "Yes, I'm currently licensed" gets their own words. Until 2027-01-01
 * they were told "No license yet? Apply anyway." In the 28 days before, 48 of them came from
 * TikTok and pressed the button; 13 typed anything, against 24 of 50 on the unlicensed path.
 */
interface ApplyIntroProps {
  /** The visitor arrived on a recruiter's link. Holds the name's line so nothing jumps when it loads. */
  hasRecruiterLink: boolean;
  recruiterName: string | null;
  /** The visitor chose the licensed path before reaching the form. */
  licensed?: boolean;
}

export function ApplyIntro({ hasRecruiterLink, recruiterName, licensed = false }: ApplyIntroProps) {
  const name = recruiterName?.trim();
  return (
    <section className="application-intro" aria-label="About this application">
      {hasRecruiterLink && (
        <p className="application-intro-invite">{name ? `${name} invited you to apply` : "\u00a0"}</p>
      )}
      <h2>{licensed ? "Join Galaxy Financial as a licensed agent" : "Sell life insurance with Galaxy Financial"}</h2>
      <p>
        Work remotely as a 1099 contractor, paid on commission only.{" "}
        {licensed
          ? "Send this application, then book your call on the next screen."
          : "No license yet? Apply anyway. We help you get it."}
      </p>
      <p className="application-intro-time">Takes about 3 minutes.</p>
    </section>
  );
}
