/**
 * What an invite form (/hire, /join) still needs before it can be sent.
 *
 * Both pages used to keep "Join Galaxy" disabled until every box was right and never said which box was
 * wrong. A licensed hire has seven things to answer, so a skipped one looked like a broken page.
 */
import { releasePayload, type ReleaseAnswer } from "@/components/contracting/ReleaseQuestion";
import { npnLooksUnusual } from "@/lib/npn";

/** key: sent to telemetry (names only, never what was typed). label: shown to the person. focus: where to send them. */
export interface MissingField { key: string; label: string; focus: string }

interface Contact { fullName: string; phone: string; email: string }
interface Hire extends Contact {
  licensed: boolean | null;
  nipr: string;
  npnMissingReason: string;
  /** They ticked "this is my NPN" for a number that looks like something else. */
  npnConfirmed: boolean;
  licenseState: string;
  release: ReleaseAnswer;
}

/** The 5 to 10 digit NPN the contracting intake accepts. */
export const isNpn = (value: string) => /^\d{5,10}$/.test(value.replace(/\D+/g, ""));

export function missingContactFields({ fullName, phone, email }: Contact, prefix: "hire" | "join"): MissingField[] {
  const out: MissingField[] = [];
  if (fullName.trim().split(/\s+/).filter(Boolean).length < 2)
    out.push({ key: "name", label: "first and last name", focus: `#${prefix}-name` });
  if (phone.replace(/\D+/g, "").length < 10)
    out.push({ key: "phone", label: "10-digit phone number", focus: `#${prefix}-phone` });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
    out.push({ key: "email", label: "email address", focus: `#${prefix}-email` });
  return out;
}

export function missingHireFields(form: Hire): MissingField[] {
  const out = missingContactFields(form, "hire");
  if (form.licensed === null)
    out.push({ key: "license", label: "whether you are licensed", focus: '[data-testid="hire-licensed"]' });
  if (form.licensed !== true) return out;
  if (!isNpn(form.nipr) && form.npnMissingReason.trim().length < 3)
    out.push({ key: "npn", label: "NPN, or a short note on why you don't have it yet", focus: "#hire-npn" });
  else if (npnLooksUnusual(form.nipr) && !form.npnConfirmed)
    out.push({ key: "npn_check", label: "a second look at your NPN", focus: "#hire-npn" });
  if (form.licenseState.length !== 2)
    out.push({ key: "license_state", label: "state you are licensed in", focus: "#hire-license-state" });
  if (releasePayload(form.release) === null)
    out.push(form.release.choice === "yes"
      ? { key: "release_carriers", label: "carriers you need a release from", focus: '#hire-release input:not([type="radio"])' }
      : { key: "release", label: "answer on carrier releases", focus: "#hire-release input" });
  return out;
}

/** Move the person to the first box that needs them. */
export function focusMissing(field: MissingField | undefined) {
  const box = field && document.querySelector<HTMLElement>(field.focus);
  if (!box) return;
  box.focus({ preventScroll: true });
  // A box that already has focus (the name box starts with it) does not scroll on focus().
  box.scrollIntoView?.({ block: "center" });
}
