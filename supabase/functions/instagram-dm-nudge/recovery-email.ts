// The one email an applicant gets after stopping partway through /apply.
//
// Until 2026-12-24 every one of these linked to a blank form tagged
// utm_source=instagram, whoever it went to. Applicants retyped everything, a
// Snapchat applicant was filed as Instagram, and two people who had come in on
// an agent's /r/ link were assigned to the owner because the link had no ref.

const SLUG = /^[a-zA-Z0-9_-]{1,64}$/;
const UTM: Array<[saved: string, param: string]> = [
  ["source", "source"],
  ["utmSource", "utm_source"],
  ["utmMedium", "utm_medium"],
  ["utmCampaign", "utm_campaign"],
  ["utmContent", "utm_content"],
  ["utmTerm", "utm_term"],
];

type FormData = Record<string, unknown> | null | undefined;

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The recruiter link the applicant arrived on, or null. */
export function recruiterSlug(form: FormData): string | null {
  const saved = text(form?.refSlug);
  if (SLUG.test(saved)) return saved;
  const landing = text(form?.firstLandingUrl);
  if (!landing) return null;
  try {
    const url = new URL(landing, "https://galaxyfinancial.org");
    const slug = url.searchParams.get("ref") ?? url.pathname.match(/^\/r\/([^/]+)\/?$/)?.[1] ?? "";
    return SLUG.test(slug) ? slug : null;
  } catch {
    return null;
  }
}

/** /apply link that reopens the saved answers and keeps the original source and recruiter. */
export function recoveryLink(partialId: string, form: FormData): string {
  const url = new URL("https://galaxyfinancial.org/apply");
  url.searchParams.set("resume", partialId);
  const ref = recruiterSlug(form);
  if (ref) url.searchParams.set("ref", ref);
  for (const [saved, param] of UTM) {
    const value = text(form?.[saved]);
    if (value) url.searchParams.set(param, value);
  }
  // No known source: say it came back through this email rather than guess a platform.
  if (!url.searchParams.has("utm_source") && !url.searchParams.has("source")) {
    url.searchParams.set("utm_source", "email");
    url.searchParams.set("utm_medium", "recovery");
  }
  return url.toString();
}

export function recoveryEmailText(firstName: string | null, form: FormData, link: string): string {
  const fromInstagram = ["ig", "instagram"].includes(text(form?.utmSource).toLowerCase());
  return `yo${firstName ? ` ${firstName}` : ""}, it's sam from ${fromInstagram ? "ig" : "galaxy"}.\n\nyou started the application and didn't finish. takes 2 minutes, finish it here and i'll reach out:\n${link}\n\nif something's not clear just reply here.\n\nsam`;
}
