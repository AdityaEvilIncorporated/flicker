import {
  computeFullBill,
  priceForWeight,
  readTaxClass,
  splitByWeights,
  splitEqually,
  type FullBill,
  type TaxClass,
} from '@flicker/money';
import type { BillLine, Discount, TaxRules } from './offline-bodies';

/**
 * How a bill is worked out and numbered. The server and a device without internet both use this, so
 * they get the same amounts. Nothing here may import either.
 */

/** The most orders one bill is made for. */
export const MAX_ORDERS = 20;
/** The most lines on a bill, with those of every order. The database has the same limit. */
export const MAX_BILL_LINES = 1000;

/** GST allows 16 characters: the series, a slash, the year, a slash and the count. */
const FOR_SERIES_AND_COUNT = 10;
const MOST_IN_A_YEAR = 9_999_999;

/** How many bills a series can number in one financial year. */
export const lastSequence = (series: string): number =>
  Math.min(MOST_IN_A_YEAR, 10 ** (FOR_SERIES_AND_COUNT - series.length) - 1);

/** `A/2627/000001`, or `A7KQ/2627/000001` for a series that has a code behind its letters. */
export function formatNumber(series: string, financialYear: string, sequence: number): string {
  if (!Number.isInteger(sequence) || sequence < 1 || sequence > lastSequence(series)) {
    throw new RangeError('No number for this bill');
  }
  const digits = Math.min(6, FOR_SERIES_AND_COUNT - series.length);
  return `${series}/${financialYear}/${String(sequence).padStart(digits, '0')}`;
}

export function taxClassOf(code: string): TaxClass {
  const found = readTaxClass(code);
  if (found === null) throw new RangeError('Not a tax this app knows');
  return found;
}

/** Throws a `RangeError` for amounts that make no sense, such as more off than the bill. */
export function workOut(bill: {
  readonly rules: TaxRules;
  readonly lines: readonly Pick<BillLine, 'linePaise' | 'taxClass'>[];
  readonly discount: Discount | null;
  /** Only when the diner agreed. */
  readonly serviceCharge: boolean;
}): FullBill {
  const { rules, discount } = bill;
  if (bill.serviceCharge && rules.serviceCharge === null) {
    throw new RangeError('This restaurant takes no service charge');
  }
  return computeFullBill({
    lines: bill.lines.map((l) => ({ amount: l.linePaise, taxClass: taxClassOf(l.taxClass) })),
    discount: discount === null ? null : { type: discount.type, value: discount.value },
    regime: rules.regime,
    serviceCharge:
      bill.serviceCharge && rules.serviceCharge !== null
        ? {
            percent: rules.serviceCharge.percent,
            taxClass: taxClassOf(rules.serviceCharge.taxClass),
          }
        : null,
    round: rules.roundToRupee,
  });
}

/** Something staff typed, with its price for one piece or one kilogram, as a line of a bill. */
export function toBillLine(
  typed: Pick<BillLine, 'name' | 'amount' | 'unitPaise'> & { readonly taxClass: string | null },
  typedTaxClass: string,
): BillLine {
  const { name, amount, unitPaise, taxClass } = typed;
  return {
    orderId: null,
    lineId: null,
    name,
    variantName: null,
    choices: [],
    amount,
    unitPaise,
    linePaise:
      amount.unit === 'piece' ? unitPaise * amount.count : priceForWeight(unitPaise, amount.grams),
    taxClass: taxClass ?? typedTaxClass,
  };
}

/** What a bill gets smaller by without its service charge, rounded as the bill is. */
export function withoutCharge(bill: {
  readonly totalPaise: number;
  readonly roundOffPaise: number;
  readonly roundToRupee: boolean;
  readonly charge: { readonly taxable: number; readonly cgst: number; readonly sgst: number };
}) {
  const { taxable, cgst, sgst } = bill.charge;
  const exact = bill.totalPaise - bill.roundOffPaise - taxable - cgst - sgst;
  const total = bill.roundToRupee ? Math.floor((exact + 50) / 100) * 100 : exact;
  const amount = bill.totalPaise - total;
  return {
    amountPaise: amount,
    taxablePaise: taxable,
    cgstPaise: cgst,
    sgstPaise: sgst,
    roundOffPaise: amount - taxable - cgst - sgst,
  };
}

/** Whether a discount is above what the restaurant lets a cashier give alone. */
export const isAboveLimit = (
  { discountLimitPercent }: TaxRules,
  { subtotal, discount }: Pick<FullBill, 'subtotal' | 'discount'>,
): boolean => BigInt(discount) * 100n > BigInt(discountLimitPercent) * BigInt(subtotal);

/** What a line costs with its tax, after its share of the discount. */
export interface PayableLine {
  readonly position: number;
  readonly paise: number;
}
export interface PersonsLines {
  /** `share` says how a line is divided: 2 and 1 for three pieces that two people had. */
  readonly lines: readonly { readonly position: number; readonly share: number }[];
}

export const splitByPerson = (payablePaise: number, people: number): number[] =>
  splitEqually(payablePaise, people);

/**
 * What each pays for what they had. A service charge and the rounding are divided in the same way
 * as the food, so that all parts together are exactly the bill. Null if a line is left out, or if a
 * line is named that is not on the bill.
 */
export function splitByItem(
  payablePaise: number,
  lines: readonly PayableLine[],
  people: readonly PersonsLines[],
): number[] | null {
  const shares = new Map(lines.map((l) => [l.position, people.map(() => 0)]));
  for (const [i, person] of people.entries()) {
    for (const { position, share } of person.lines) {
      const all = shares.get(position);
      if (all === undefined) return null;
      all[i] = (all[i] ?? 0) + share;
    }
  }
  const had = people.map(() => 0);
  for (const { position, paise } of lines) {
    const all = shares.get(position) ?? [];
    if (all.every((s) => s === 0)) return null;
    for (const [i, part] of splitByWeights(paise, all).entries()) had[i] = (had[i] ?? 0) + part;
  }
  return splitByWeights(payablePaise, had);
}
