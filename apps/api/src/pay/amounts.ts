const HUNDRED = 100_00;
/** Above this, a bank asks the payer each time, so nothing can be charged by itself. */
export const AUTOPAY_MAX_PAISE = 15_000_00;

/**
 * The highest amount an approval asks for: 30% above the price, in full hundreds, so that a small
 * rise needs no new approval. Null: the price is too high to be charged by itself.
 */
export function highestAmount(monthPaise: number): number | null {
  if (monthPaise <= 0 || monthPaise > AUTOPAY_MAX_PAISE) return null;
  // In whole numbers: 1.3 is not exact.
  const above = Math.ceil((monthPaise * 13) / (10 * HUNDRED)) * HUNDRED;
  return Math.min(above, AUTOPAY_MAX_PAISE);
}
