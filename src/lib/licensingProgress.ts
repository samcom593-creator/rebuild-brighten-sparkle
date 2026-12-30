// One vocabulary for the licensing ladder a recruit climbs after applying (2026-12-08).
//
// Sam: "very easy for me to see a breakdown of agents who pass their insurance license, pass
// their course." The Pre-Licensing page already held every name and stage, but nothing in the
// app linked to it. The owner's Home card and the page both read this file, so a number on Home
// opens the page filtered to the same people.

/** The page's filter value for people who became licensed in the last RECENTLY_LICENSED_DAYS. */
export const RECENTLY_LICENSED_KEY = "licensed_recent" as const;
export const RECENTLY_LICENSED_DAYS = 30;
export const RECENTLY_LICENSED_LABEL = `Licensed, last ${RECENTLY_LICENSED_DAYS} days`;

/** Steps between "applied" and "licensed", in the order a recruit reaches them. */
export const LICENSING_LADDER = [
  { key: "course_purchased", label: "In the course", hideWhenEmpty: false },
  { key: "finished_course", label: "Finished the course", hideWhenEmpty: false },
  { key: "test_scheduled", label: "Exam booked", hideWhenEmpty: false },
  { key: "passed_test", label: "Passed the exam", hideWhenEmpty: false },
  { key: "fingerprints_done", label: "Fingerprints done", hideWhenEmpty: true },
  { key: "waiting_on_license", label: "Waiting on the license", hideWhenEmpty: false },
] as const;

export type LicensingLadderKey = (typeof LICENSING_LADDER)[number]["key"];

export const LICENSING_LADDER_KEYS: LicensingLadderKey[] = LICENSING_LADDER.map((step) => step.key);

/** ISO time RECENTLY_LICENSED_DAYS before `now`: the lower bound for "recently licensed". */
export function recentlyLicensedSince(now: Date = new Date()): string {
  return new Date(now.getTime() - RECENTLY_LICENSED_DAYS * 86_400_000).toISOString();
}

/** The Pre-Licensing page opened on one stage. */
export function prelicensingHref(stage: string): string {
  return `/dashboard/prelicensing?stage=${encodeURIComponent(stage)}`;
}

/** A `?stage=` value the page accepts, or null. Anything else in the URL is ignored. */
export function parseStageParam<T extends string>(value: string | null | undefined, allowed: readonly T[]): T | null {
  if (!value) return null;
  return (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

/** How many people sit on each ladder step. Steps with nobody are 0, never missing. */
export function countLadder(rows: ReadonlyArray<{ license_progress: string | null }>): Record<LicensingLadderKey, number> {
  const counts = Object.fromEntries(LICENSING_LADDER_KEYS.map((key) => [key, 0])) as Record<LicensingLadderKey, number>;
  for (const row of rows) {
    const key = row.license_progress as LicensingLadderKey | null;
    if (key && key in counts) counts[key] += 1;
  }
  return counts;
}

/** "Maria Lopez" -> "Maria L." for a tight list of names; falls back to whichever part exists. */
export function shortName(first: string | null | undefined, last: string | null | undefined): string {
  const f = (first ?? "").trim();
  const l = (last ?? "").trim();
  if (f && l) return `${f} ${l[0].toUpperCase()}.`;
  return f || l || "No name";
}
