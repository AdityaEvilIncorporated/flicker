import type { Discount } from './carried/core/gst.ts';
import {
  computeTaxBill as compute,
  type TaxBill,
  type TaxBillLineInput,
  type TaxRegime,
} from './carried/core/tax.ts';

const isPaise = (n: number) => Number.isSafeInteger(n) && n >= 0;

/**
 * Work out a bill. Refuses amounts and discounts that make no sense (part of a paisa, below zero,
 * more than the bill), which the carried engine would turn into a wrong or negative total.
 */
export function computeTaxBill(
  lines: TaxBillLineInput[],
  discount: Discount | null = null,
  regime: TaxRegime = 'regular',
): TaxBill {
  if (!lines.every((l) => isPaise(l.amount))) throw new RangeError('A line amount is not valid');
  const subtotal = lines.reduce((sum, l) => sum + l.amount, 0);
  if (!isPaise(subtotal)) throw new RangeError('The bill is too large');
  if (discount) {
    const most = discount.type === 'percent' ? 100 : subtotal;
    if (!isPaise(discount.value) || discount.value > most) {
      throw new RangeError('The discount is not valid');
    }
  }
  return compute(lines, discount, regime);
}
