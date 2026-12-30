// lead-number-finder's matching rules, kept apart from the network so they can be tested.
//
// Tracerfy is asked who lives at the lead's address under the lead's name (find_owner: false). It can still
// return a relative with the same last name, a namesake of another age, or someone who has died. A wrong
// person's number on a card means an agent calls a stranger, so a person is taken only when:
//   - the last name matches (letters only, suffixes like JR dropped, hyphenated halves accepted),
//   - the first initial matches (nicknames keep the initial far more often than not: Robert/Rob, not Bob),
//   - the age is within 3 years of the lead's (or the birth year within 1), when both sides know it,
//   - they are not marked deceased and not marked a litigator.
// Of a matched person's numbers, any Tracerfy marks Do Not Call or TCPA (litigator) is dropped; the rest go
// mobile first, then by Tracerfy's rank. The database makes the final call on each number.

export type TracerfyPhone = {
  number?: string | null;
  type?: string | null;
  dnc?: boolean | null;
  tcpa?: boolean | null;
  rank?: number | null;
};

export type TracerfyPerson = {
  first_name?: string | null;
  last_name?: string | null;
  age?: string | number | null;
  dob?: string | null;
  deceased?: boolean | null;
  litigator?: boolean | null;
  phones?: TracerfyPhone[] | null;
  emails?: { email?: string | null; rank?: number | null }[] | null;
};

export type LeadIdentity = {
  first_name: string | null;
  last_name: string | null;
  age: number | null;
  dob: string | null; // YYYY-MM-DD
};

export type PersonVerdict = { person: TracerfyPerson | null; why: string };

const SUFFIXES = new Set(["jr", "sr", "ii", "iii", "iv", "v"]);
const AGE_SLACK = 3;
const BIRTH_YEAR_SLACK = 1;

function words(value: string | null | undefined): string[] {
  return (value ?? "")
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .split(/[^a-z]+/)
    .filter(Boolean);
}

/** The last-name words that identify a family name: suffixes dropped. */
export function lastNameParts(value: string | null | undefined): string[] {
  return words(value).filter((w) => !SUFFIXES.has(w));
}

export function lastNamesMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = lastNameParts(a);
  const pb = lastNameParts(b);
  if (pa.length === 0 || pb.length === 0) return false;
  if (pa.join("") === pb.join("")) return true;
  // "Garcia-Lopez" vs "Lopez": any shared word of 3+ letters
  return pa.some((w) => w.length >= 3 && pb.includes(w));
}

export function firstInitialsMatch(a: string | null | undefined, b: string | null | undefined): boolean {
  const fa = words(a)[0];
  const fb = words(b)[0];
  return Boolean(fa && fb && fa[0] === fb[0]);
}

function birthYear(dob: string | null | undefined): number | null {
  const m = /^(\d{4})/.exec((dob ?? "").trim());
  if (!m) return null;
  const y = Number(m[1]);
  return y > 1900 && y < 2100 ? y : null;
}

function ageOf(value: string | number | null | undefined): number | null {
  const n = typeof value === "number" ? value : Number(String(value ?? "").trim());
  return Number.isFinite(n) && n > 0 && n < 120 ? Math.round(n) : null;
}

/**
 * Whether the ages agree: birth years when both sides have one (within 1), else ages (within 3, a lead's age
 * is its age on the day it was bought). `gap` orders several fits; unknown sorts after every known fit.
 */
export function ageCheck(lead: LeadIdentity, person: TracerfyPerson): { fits: boolean; gap: number } {
  const ly = birthYear(lead.dob);
  const py = birthYear(person.dob);
  if (ly !== null && py !== null) {
    const gap = Math.abs(ly - py);
    return { fits: gap <= BIRTH_YEAR_SLACK, gap };
  }
  const la = ageOf(lead.age);
  const pa = ageOf(person.age);
  if (la !== null && pa !== null) {
    const gap = Math.abs(la - pa);
    return { fits: gap <= AGE_SLACK, gap };
  }
  return { fits: true, gap: AGE_SLACK + 1 };
}

/** The one person at the address who is the lead, or null with the reason. */
export function pickPerson(lead: LeadIdentity, persons: TracerfyPerson[] | null | undefined): PersonVerdict {
  const list = Array.isArray(persons) ? persons : [];
  if (list.length === 0) return { person: null, why: "nobody found at the address" };
  const reasons = new Set<string>();
  const fits: { person: TracerfyPerson; gap: number }[] = [];
  for (const p of list) {
    if (!lastNamesMatch(lead.last_name, p.last_name)) { reasons.add("different last name"); continue; }
    if (!firstInitialsMatch(lead.first_name, p.first_name)) { reasons.add("different first name"); continue; }
    const age = ageCheck(lead, p);
    if (!age.fits) { reasons.add("different age"); continue; }
    // A litigator among the people who could be the lead closes the lead: never risk the call.
    if (p.litigator === true) return { person: null, why: "litigator" };
    if (p.deceased === true) { reasons.add("deceased"); continue; }
    fits.push({ person: p, gap: age.gap });
  }
  if (fits.length === 0) return { person: null, why: [...reasons].join(", ") || "no match" };
  fits.sort((x, y) => x.gap - y.gap);
  return { person: fits[0].person, why: fits.length > 1 ? `${fits.length} matches, closest age taken` : "matched" };
}

/** A matched person's callable numbers, best first: no Do Not Call, no litigator, mobile before landline. */
export function callableNumbers(person: TracerfyPerson | null): string[] {
  if (!person || !Array.isArray(person.phones)) return [];
  const seen = new Set<string>();
  return person.phones
    .filter((p) => p && p.dnc !== true && p.tcpa !== true)
    .map((p) => ({
      digits: String(p.number ?? "").replace(/\D/g, "").replace(/^1(?=\d{10}$)/, ""),
      mobile: /mobile|wireless|cell/i.test(String(p.type ?? "")),
      rank: Number.isFinite(Number(p.rank)) ? Number(p.rank) : 99,
    }))
    .filter((p) => p.digits.length === 10)
    .sort((a, b) => Number(b.mobile) - Number(a.mobile) || a.rank - b.rank)
    .map((p) => p.digits)
    .filter((d) => (seen.has(d) ? false : (seen.add(d), true)));
}

export function bestEmail(person: TracerfyPerson | null): string | null {
  if (!person || !Array.isArray(person.emails)) return null;
  const sorted = [...person.emails]
    .filter((e) => e && typeof e.email === "string" && e.email.includes("@"))
    .sort((a, b) => (Number(a.rank) || 99) - (Number(b.rank) || 99));
  return sorted[0]?.email?.trim().toLowerCase() ?? null;
}
