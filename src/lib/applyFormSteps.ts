/**
 * Which /apply step owns each field, and how to name it to an applicant.
 *
 * The last screen used to answer an error on an earlier step with the raw field
 * name ("Please go back and fix: niprNumber") and leave the applicant there.
 */
export const APPLY_FIELDS: Record<string, { step: number; label: string }> = {
  firstName: { step: 1, label: "first name" },
  lastName: { step: 1, label: "last name" },
  email: { step: 1, label: "email address" },
  phone: { step: 1, label: "phone number" },
  city: { step: 1, label: "city" },
  state: { step: 1, label: "state" },
  instagramHandle: { step: 1, label: "Instagram handle" },
  carrier: { step: 1, label: "mobile carrier" },
  yearsExperience: { step: 2, label: "years of experience" },
  previousCompany: { step: 2, label: "previous company" },
  numberOfDownlines: { step: 2, label: "team size" },
  licenseStatus: { step: 3, label: "license status" },
  niprNumber: { step: 3, label: "NPN" },
  licensedStates: { step: 3, label: "licensed states" },
  availability: { step: 4, label: "availability" },
  motivation: { step: 4, label: "motivation" },
};

export const MOTIVATION_MIN_LENGTH = 25;

/** Earliest step holding one of these fields, or null when none is on the form. */
export function firstInvalidStep(fields: string[]): number | null {
  const found = fields.flatMap((field) => (APPLY_FIELDS[field] ? [APPLY_FIELDS[field].step] : []));
  return found.length ? Math.min(...found) : null;
}

/** "NPN" / "city and state" / "city, state and NPN". Unknown names are dropped. */
export function describeFields(fields: string[]): string {
  const labels = [...new Set(fields.flatMap((field) => (APPLY_FIELDS[field] ? [APPLY_FIELDS[field].label] : [])))];
  if (labels.length < 2) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/**
 * Why a licensed applicant's NPN is not acceptable yet, or null when it is.
 * Same rule as submit-application (5 to 10 digits).
 */
export function licensedNpnIssue(licenseStatus: string | undefined, npn: string | undefined): string | null {
  if (licenseStatus !== "licensed") return null;
  const digits = (npn ?? "").replace(/\D/g, "");
  if (!digits) return "Your NPN (National Producer Number) is required to confirm your license";
  return /^\d{5,10}$/.test(digits) ? null : "Your NPN is 5 to 10 digits";
}

/**
 * iPhones type a curly apostrophe by default, and submit-application only
 * accepts the straight one, so O’Brien was refused after the last step.
 */
export function straightenApostrophes(name: string): string {
  return name.replace(/[\u2018\u2019\u02BC\u0060\u00B4]/g, "'");
}

/** Mirrors the name rule in submit-application. */
export const APPLICANT_NAME_PATTERN = /^[\p{L}\s'.\-,]+$/u;
