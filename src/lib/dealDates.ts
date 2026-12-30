const DAY_MS = 86_400_000;
const KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Start dates further than this from the sale are almost always a typo or the client's birth date. */
export const START_DATE_DAYS = 180;

const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** A line to show under the start date, or null when it looks right. Never blocks a post. */
export function startDateHint(startDate: string, saleDate: string): string | null {
  if (!KEY.test(startDate) || !KEY.test(saleDate)) return null;
  const gap = days(saleDate, startDate);
  if (!Number.isFinite(gap) || Math.abs(gap) <= START_DATE_DAYS) return null;
  return `Check this date. It is more than 6 months ${gap < 0 ? "before" : "after"} the sale.`;
}

/** A line to show under the date of birth, or null when it looks right. Never blocks a post. */
export function birthDateHint(birthDate: string, today: string): string | null {
  if (!KEY.test(birthDate) || !KEY.test(today)) return null;
  const age = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4)) - (today.slice(5) < birthDate.slice(5) ? 1 : 0);
  if (birthDate > today) return "Check this date. It is in the future.";
  if (age > 100) return "Check the year. This client would be over 100.";
  if (age < 18) return `Check the year. This client would be ${age}.`;
  return null;
}
