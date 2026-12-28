import type { TaxBill } from './carried/core/tax.ts';

/** The same bill for a restaurant that switched off rounding to the nearest rupee. */
export function withoutRounding(bill: TaxBill): TaxBill {
  return { ...bill, roundOff: 0, total: bill.total - bill.roundOff };
}
