export type ReferralRow = { first_name: string; phone: string };
export const MAX_REFERRALS = 3;

/** Ten digits, with the +1 a phone adds when a number is pasted or shared taken off. */
const phone10 = (raw: string) => raw.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
const isReady = (row: ReferralRow) => row.first_name.trim().length > 0 && /^[2-9]\d{2}[2-9]\d{6}$/.test(phone10(row.phone));

/** A row counts only with a first name and a real ten-digit US phone. */
export function validReferrals(rows: ReferralRow[]): ReferralRow[] {
  return rows
    .filter(isReady)
    .map((row) => ({ first_name: row.first_name.trim(), phone: phone10(row.phone) }))
    .slice(0, MAX_REFERRALS);
}

/** Rows the agent typed something into that cannot be saved yet. They stay on screen; they are never dropped quietly. */
export function unfinishedReferrals<T extends ReferralRow>(rows: T[]): T[] {
  return rows.filter((row) => !isReady(row) && (row.first_name.trim() !== "" || row.phone.trim() !== ""));
}
