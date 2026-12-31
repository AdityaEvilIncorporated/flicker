import { splitByWeights } from './split.ts';

/**
 * What of a saved bill is given back, for a credit note. All from the bill's own amounts: no tax is
 * worked out anew, so the notes of one bill add up to exactly that bill and never to more.
 */

/** One line of a bill, or its service charge. */
export interface CreditPart {
  readonly taxable: number;
  readonly cgst: number;
  readonly sgst: number;
  readonly vat: number;
}
export interface CreditAmounts {
  /** In the order of the bill's parts. */
  readonly parts: readonly CreditPart[];
  /** The bill's own rounding, or the share of it that is given back. */
  readonly roundOff: number;
}

export const NOTHING_BACK: CreditPart = { taxable: 0, cgst: 0, sgst: 0, vat: 0 };
/** What a part costs with its tax. */
export const withTax = (p: CreditPart): number => p.taxable + p.cgst + p.sgst + p.vat;

const less = (a: CreditPart, b: CreditPart): CreditPart => ({
  taxable: a.taxable - b.taxable,
  cgst: a.cgst - b.cgst,
  sgst: a.sgst - b.sgst,
  vat: a.vat - b.vat,
});

/** What is left of a bill after the notes that it has. */
export function creditLeft(bill: CreditAmounts, given: CreditAmounts): CreditAmounts {
  const parts = bill.parts.map((p, i) => less(p, given.parts[i] ?? NOTHING_BACK));
  if (!parts.every((p) => Object.values(p).every((n) => Number.isSafeInteger(n) && n >= 0))) {
    throw new RangeError('More was given back than the bill');
  }
  return { parts, roundOff: bill.roundOff - given.roundOff };
}

/** Whole paise nearest to `part` of `all` of an amount, also where the product is a huge number. */
const share = (amount: number, part: number, all: number): number =>
  Number((2n * BigInt(amount) * BigInt(part) + BigInt(all)) / (2n * BigInt(all)));

/** `amount`, tax included, from one part. The tax follows the whole part, so nothing adds up wrong. */
function fromPart(whole: CreditPart, given: CreditPart, amount: number): CreditPart {
  const left = less(whole, given);
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > withTax(left)) {
    throw new RangeError('More than is left');
  }
  if (amount === withTax(left)) return left;
  // Both halves of GST stay the same, as on the bill.
  if (whole.cgst === whole.sgst && given.cgst === given.sgst && whole.vat === 0) {
    const fits = share(withTax(given) + amount, whole.cgst, withTax(whole)) - given.cgst;
    const least = Math.max(0, Math.ceil((amount - left.taxable) / 2));
    const most = Math.min(left.cgst, Math.floor(amount / 2));
    if (least <= most) {
      const half = Math.min(Math.max(fits, least), most);
      return { taxable: amount - 2 * half, cgst: half, sgst: half, vat: 0 };
    }
  }
  const [taxable = 0, cgst = 0, sgst = 0, vat = 0] = splitByWeights(amount, [
    left.taxable,
    left.cgst,
    left.sgst,
    left.vat,
  ]);
  return { taxable, cgst, sgst, vat };
}

/** `amount` of what is to be paid, from every part in proportion. All that is left is all of it. */
export function creditAmount(
  bill: CreditAmounts,
  given: CreditAmounts,
  amount: number,
): CreditAmounts {
  const left = creditLeft(bill, given);
  const weights = left.parts.map(withTax);
  const parts = weights.reduce((sum, w) => sum + w, 0);
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > parts + left.roundOff) {
    throw new RangeError('More than is left');
  }
  if (amount === parts + left.roundOff) return left;
  // A bill that was rounded up has a few paise that belong to no part.
  const taxed = Math.min(amount, parts);
  const shares = splitByWeights(taxed, weights);
  return {
    parts: bill.parts.map((p, i) => fromPart(p, given.parts[i] ?? NOTHING_BACK, shares[i] ?? 0)),
    roundOff: amount - taxed,
  };
}

/** Amounts, tax included, from the parts with these indexes. */
export function creditParts(
  bill: CreditAmounts,
  given: CreditAmounts,
  wanted: ReadonlyMap<number, number>,
): CreditAmounts {
  return {
    parts: bill.parts.map((p, i) =>
      fromPart(p, given.parts[i] ?? NOTHING_BACK, wanted.get(i) ?? 0),
    ),
    roundOff: 0,
  };
}
