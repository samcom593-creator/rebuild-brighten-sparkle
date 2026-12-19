/** Payments in a year for each payment frequency an agent may correct; single pay and other are Sam's. */
export const PAYMENTS_A_YEAR: Record<string, number | undefined> = { annual: 1, semiannual: 2, quarterly: 4, monthly: 12 };

export const PREMIUM_VS_FACE_ERROR = "The monthly premium is as big as the face amount. Check both numbers.";

/** A month's premium as big as the whole payout means the face amount was typed as the premium. */
export function premiumCoversFace(annualPremium: number, faceAmount: number): boolean {
  return Math.round((annualPremium / 12) * 100) / 100 >= faceAmount;
}
