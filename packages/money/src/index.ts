/**
 * Money, tax and the India calendar. Amounts are always whole paise.
 * `carried/` holds the proven code from `tableos-fresh`; use it only through this file.
 */
export { formatPaise, formatPrintRupees, parseRupees } from './carried/core/money.ts';
export { businessDate, createClock, financialYear, type Clock } from './carried/core/clock.ts';
export {
  billTitle,
  charges,
  COMPOSITION_NOTE,
  isTaxRegime,
  TAX_REGIMES,
  taxClassLabel,
  type TaxBill,
  type TaxBillLine,
  type TaxBillLineInput,
  type TaxClass,
  type TaxKind,
  type TaxRegime,
} from './carried/core/tax.ts';
export type { Discount } from './carried/core/gst.ts';
export { computeTaxBill } from './bill.ts';
export { gstRatesOn, readTaxClass, RESTAURANT_GST_RATES } from './rates.ts';
export { splitByWeights, splitEqually } from './split.ts';
export {
  canTaxServiceCharge,
  computeFullBill,
  taxRows,
  type FullBill,
  type FullBillInput,
  type ServiceCharge,
  type ServiceChargeInput,
} from './full-bill.ts';
export {
  creditAmount,
  creditLeft,
  creditParts,
  NOTHING_BACK,
  withTax,
  type CreditAmounts,
  type CreditPart,
} from './credit.ts';
export { withoutRounding } from './rounding.ts';
export { priceForWeight } from './weight.ts';
