export type ReferralRow = { first_name: string; phone: string };
export const MAX_REFERRALS = 3;

/** A row counts only with a first name and a ten-digit phone. Anything else is ignored, never an error. */
export function validReferrals(rows: ReferralRow[]): ReferralRow[] {
  return rows
    .map((row) => ({ first_name: row.first_name.trim(), phone: row.phone.replace(/\D/g, "") }))
    .filter((row) => row.first_name.length > 0 && row.phone.length === 10)
    .slice(0, MAX_REFERRALS);
}
