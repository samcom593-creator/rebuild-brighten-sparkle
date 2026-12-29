/**
 * Fixing a lead's contact details while working it (Sam, 2026-12-29): "I have a problem with agents putting bad
 * phone numbers in ... I frequently use TruePeopleSearch ... allowing them when they work leads to add the email".
 *
 * 786 leads had been marked "bad number" (12% of everything worked) and only 7 of the 323 still on agents' lists
 * had a second number anywhere Galaxy holds one, so the new number has to come from a lookup. The agent does the
 * lookup (one tap opens the search with the client's name and state filled in) and types what they found; the
 * database function my_lead_update_contact applies the same rules as cleanUsPhone below.
 */

/** Ten digits a US line can really have, or null. Area code and exchange cannot start with 0 or 1, cannot be
 *  N11 (211, 911 ...), 555 is never a client's line, and ten of one digit is a placeholder. A leading 1 is dropped. */
export function cleanUsPhone(raw: string | null | undefined): string | null {
  let d = (raw ?? "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) d = d.slice(1);
  if (!/^[2-9]\d{2}[2-9]\d{6}$/.test(d)) return null;
  if (d.slice(1, 3) === "11" || d.slice(4, 6) === "11") return null;
  if (d.slice(3, 6) === "555") return null;
  if (/^(\d)\1{9}$/.test(d)) return null;
  return d;
}

/** Why a typed number is refused, in words an agent can act on; null when it is fine or still being typed. */
export function phoneProblem(raw: string | null | undefined): string | null {
  const d = (raw ?? "").replace(/\D/g, "");
  if (!d) return null;
  if (d.length < 10) return null;
  if (d.length > 11 || (d.length === 11 && !d.startsWith("1"))) return "That is more than 10 digits.";
  return cleanUsPhone(d) ? null : "That is not a working US number. Check the digits.";
}

export function formatUsPhone(d: string): string {
  return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : d;
}

/** A plain email check: something@domain.tld, no spaces, at most 254 characters. Returns it lowercased. */
export function cleanEmail(raw: string | null | undefined): string | null {
  const e = (raw ?? "").trim().toLowerCase();
  if (!e || e.length > 254) return null;
  return /^[a-z0-9._%+'-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(e) && !e.includes("..") ? e : null;
}

const slug = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

/**
 * Searches the agent opens themselves, in a new tab, with the client's name and where they live filled in.
 * Galaxy never fetches these sites: the agent reads the result and types the number they trust.
 */
export function peopleSearchLinks(input: { first?: string | null; last?: string | null; city?: string | null; state?: string | null }) {
  const first = (input.first ?? "").trim();
  const last = (input.last ?? "").trim();
  const name = [first, last].filter(Boolean).join(" ");
  if (!name) return [];
  const state = (input.state ?? "").trim().toUpperCase();
  const city = (input.city ?? "").trim();
  const where = city && state ? `${city}, ${state}` : state;
  const tps = new URL("https://www.truepeoplesearch.com/results");
  tps.searchParams.set("name", name);
  if (where) tps.searchParams.set("citystatezip", where);
  const fpsWhere = slug([city, state].filter(Boolean).join(" "));
  const fps = `https://www.fastpeoplesearch.com/name/${slug(name)}${fpsWhere ? `_${fpsWhere}` : ""}`;
  return [
    { key: "tps", label: "TruePeopleSearch", href: tps.toString() },
    { key: "fps", label: "FastPeopleSearch", href: fps },
  ];
}
