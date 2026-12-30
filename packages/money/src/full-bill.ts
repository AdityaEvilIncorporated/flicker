import { computeTaxBill } from './bill.ts';
import type { Discount } from './carried/core/gst.ts';
import {
  type GstRow,
  type TaxBill,
  type TaxBillLineInput,
  type TaxClass,
  type TaxRegime,
  type VatRow,
} from './carried/core/tax.ts';
import { withoutRounding } from './rounding.ts';

/** A service charge that the diner agreed to, in whole percent of what the food costs before tax. */
export interface ServiceChargeInput {
  readonly percent: number;
  readonly taxClass: TaxClass;
}
export interface ServiceCharge {
  readonly percent: number;
  readonly taxClass: string;
  /** Before tax. */
  readonly amount: number;
  readonly cgst: number;
  readonly sgst: number;
}
export interface FullBill extends TaxBill {
  /** Inside `taxable`, the taxes and `total`, but not in `subtotal` or `lines`. */
  readonly serviceCharge: ServiceCharge | null;
}

export interface FullBillInput {
  readonly lines: TaxBillLineInput[];
  readonly discount: Discount | null;
  readonly regime: TaxRegime;
  /** Left out unless staff added it to this bill. There is no default. */
  readonly serviceCharge: ServiceChargeInput | null;
  /** To the nearest rupee. */
  readonly round: boolean;
}

/**
 * A whole bill with what the carried engine does not know: a service charge, and no rounding.
 * Without either it is exactly `computeTaxBill`.
 */
export function computeFullBill(input: FullBillInput): FullBill {
  const { lines, discount, regime, serviceCharge, round } = input;
  const subtotal = lines.reduce((sum, l) => sum + l.amount, 0);
  const off = discount?.type === 'amount' ? discount.value : (discount?.value ?? 0) * subtotal;
  // The carried engine spreads the discount by multiplying the two. Beyond this it is not exact.
  if (off / (discount?.type === 'percent' ? 100 : 1) > Number.MAX_SAFE_INTEGER / (subtotal || 1)) {
    throw new RangeError('The bill is too large for a discount');
  }
  const food = computeTaxBill(lines, discount, regime);
  if (serviceCharge === null) {
    return { ...(round ? food : withoutRounding(food)), serviceCharge: null };
  }

  const { percent, taxClass } = serviceCharge;
  if (!Number.isInteger(percent) || percent < 1 || percent > 100) {
    throw new RangeError('The service charge is not valid');
  }
  if (taxClass.inclusive || taxClass.kind === 'vat') {
    throw new RangeError('A service charge has GST on top, or none');
  }
  const amount = Math.floor((food.taxable * percent + 50) / 100);
  const charge = computeTaxBill([{ amount, taxClass }], null, regime);
  const taxable = food.taxable + charge.taxable;
  const cgst = food.cgst + charge.cgst;
  const sgst = food.sgst + charge.sgst;
  const exact = taxable + cgst + sgst + food.vat;
  const total = round ? Math.floor((exact + 50) / 100) * 100 : exact;
  return {
    ...food,
    taxable,
    cgst,
    sgst,
    roundOff: total - exact,
    total,
    taxes: addGstRows([...food.taxes, ...charge.taxes]),
    untaxed: food.untaxed + charge.untaxed,
    serviceCharge: {
      percent,
      taxClass: taxClass.code,
      amount,
      cgst: charge.cgst,
      sgst: charge.sgst,
    },
  };
}

function addGstRows(rows: readonly GstRow[]): GstRow[] {
  const byRate = new Map<number, GstRow>();
  for (const { rate, taxable, cgst, sgst } of rows) {
    const sum = byRate.get(rate) ?? { rate, taxable: 0, cgst: 0, sgst: 0 };
    sum.taxable += taxable;
    sum.cgst += cgst;
    sum.sgst += sgst;
    byRate.set(rate, sum);
  }
  return [...byRate.values()].sort((a, b) => a.rate - b.rate);
}

export interface TaxedAmount {
  readonly taxClass: TaxClass;
  readonly taxable: number;
  readonly cgst: number;
  readonly sgst: number;
  readonly vat: number;
}

/** The tax rows of a bill that is already saved, from its own amounts. Nothing is worked out again. */
export function taxRows(
  parts: readonly TaxedAmount[],
  regime: TaxRegime,
): { taxes: GstRow[]; vatTotals: VatRow[] } {
  const gst = parts.filter((p) => p.taxClass.kind === 'gst' && regime === 'regular');
  const vats = new Map<number, VatRow>();
  for (const { taxClass, taxable, vat } of parts) {
    if (taxClass.kind !== 'vat') continue;
    const rate = taxClass.rateBp / 100;
    const sum = vats.get(rate) ?? { rate, taxable: 0, vat: 0 };
    sum.taxable += taxable;
    sum.vat += vat;
    vats.set(rate, sum);
  }
  return {
    taxes: addGstRows(gst.map((p) => ({ ...p, rate: p.taxClass.rateBp / 100 }))),
    vatTotals: [...vats.values()].sort((a, b) => a.rate - b.rate),
  };
}

/** Whether a class can be used for a service charge: GST on top of it, or no tax. */
export const canTaxServiceCharge = (taxClass: TaxClass): boolean =>
  !taxClass.inclusive && taxClass.kind !== 'vat';

