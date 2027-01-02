/**
 * An NPN that is allowed but probably wrong.
 *
 * Every NPN issued in recent years is 8 digits starting with 1 or 2. Hires were typing a state license number into
 * the NPN box: 5 of 26 invite sign-ups from Nov 27 to Dec 30, 2026, none of whom could be contracted. Long-licensed agents do
 * have shorter NPNs, so this asks for a second look and never refuses one.
 */
export function npnLooksUnusual(raw: string): boolean {
  const digits = raw.replace(/\D+/g, "");
  return /^\d{5,10}$/.test(digits) && !/^[12]\d{7}$/.test(digits);
}

export const UNUSUAL_NPN_NOTE =
  "Most NPNs are 8 digits and start with 1 or 2. This could be your state license number. Look up your NPN free at nipr.com.";
