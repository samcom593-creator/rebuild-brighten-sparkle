/**
 * First screen of /apply: what this is, how it pays, who sent you, how long it takes.
 *
 * Agents share galaxyfinancial.org/r/<code>, which lands straight on the form. Until
 * 2026-12-17 that screen said only "Personal Information", so a visitor from a bio link
 * was asked for a name and phone number before being told what the job was. Over the 28
 * days before this, people who saw a page about the job first finished 12.8% of the
 * time, against 5.2% for people sent straight to the form.
 *
 * Every claim here is already published on the careers pages. No income figures. The
 * three minutes is measured: the median finished application took 160 seconds.
 */
interface ApplyIntroProps {
  /** The visitor arrived on a recruiter's link. Holds the name's line so nothing jumps when it loads. */
  hasRecruiterLink: boolean;
  recruiterName: string | null;
}

export function ApplyIntro({ hasRecruiterLink, recruiterName }: ApplyIntroProps) {
  const name = recruiterName?.trim();
  return (
    <section className="application-intro" aria-label="About this application">
      {hasRecruiterLink && (
        <p className="application-intro-invite">{name ? `${name} invited you to apply` : "\u00a0"}</p>
      )}
      <h2>Sell life insurance with Galaxy Financial</h2>
      <p>
        Work remotely as a 1099 contractor, paid on commission only. No license yet? Apply anyway. We help you get it.
      </p>
      <p className="application-intro-time">Takes about 3 minutes.</p>
    </section>
  );
}
