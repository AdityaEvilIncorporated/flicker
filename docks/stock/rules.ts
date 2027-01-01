/**
 * Amounts that the server and the screens work out in the same way. Nothing here reads.
 *
 * An amount is a whole number of thousandths of a gram, a millilitre or a piece, so that sums are
 * exact and a list can change from grams to kilograms without changing any record.
 */

export const UNITS = ['kg', 'g', 'l', 'ml', 'piece'] as const;
export type Unit = (typeof UNITS)[number];

const PER: Readonly<Record<Unit, number>> = {
  kg: 1_000_000,
  g: 1_000,
  l: 1_000_000,
  ml: 1_000,
  piece: 1_000,
};
/** A thousand tonnes, or a billion pieces. */
export const MOST_AMOUNT = 1_000_000_000_000;
/** Active items of one restaurant, and so the longest count and the longest file. */
export const MOST_ITEMS = 500;

const KIND: Readonly<Record<Unit, 'weight' | 'volume' | 'piece'>> = {
  kg: 'weight',
  g: 'weight',
  l: 'volume',
  ml: 'volume',
  piece: 'piece',
};
/** Kilograms can become grams, but never litres. */
export const sameKind = (a: Unit, b: Unit): boolean => KIND[a] === KIND[b];

/** What a recipe is typed in. */
export const smallUnit = (unit: Unit): Unit =>
  KIND[unit] === 'weight' ? 'g' : KIND[unit] === 'volume' ? 'ml' : 'piece';

/** What somebody typed, such as 1,200 or 17.5. Undefined when it is no amount. */
export function readAmount(text: string, unit: Unit): number | undefined {
  const clean = text.replaceAll(',', '').trim();
  if (!/^(\d{1,9}(\.\d{1,3})?|\.\d{1,3})$/.test(clean)) return undefined;
  const amount = Math.round(Number(clean) * PER[unit]);
  return amount <= MOST_AMOUNT ? amount : undefined;
}

/** Only the number, to at most three decimals. */
export function numberText(amount: number, unit: Unit): string {
  const value = Math.round((amount / PER[unit]) * 1_000) / 1_000;
  // Without this, a little less than nothing reads as -0.
  const shown = value === 0 ? 0 : value;
  return shown.toLocaleString('en-IN', { maximumFractionDigits: 3 }).replace('-', '−');
}
const WORD: Readonly<Record<Unit, string>> = { kg: 'kg', g: 'g', l: 'L', ml: 'ml', piece: 'pcs' };
export const unitText = (unit: Unit): string => WORD[unit];
export const amountText = (amount: number, unit: Unit): string =>
  `${numberText(amount, unit)} ${WORD[unit]}`;

/** Low means at the mark or under it. Less than nothing is always worth a look. */
export const isLow = ({ amount, low }: { amount: number; low: number | null }): boolean =>
  amount < 0 || (low !== null && amount <= low);

/** What a part of a purchase costs, going by what was paid for all of it. */
export const costOf = (amount: number, paid: { amount: number; pricePaise: number }): number =>
  Math.round((amount / paid.amount) * paid.pricePaise);

/** How much a sold line takes of something that one piece, or one kilogram, needs this much of. */
export const usedBy = (
  perOne: number,
  sold: { unit: 'piece'; count: number } | { unit: 'gram'; grams: number },
): number =>
  sold.unit === 'piece' ? perOne * sold.count : Math.round((perOne * sold.grams) / 1_000);

/** What one dish uses, in money. Null until each part was bought once: half a cost only misleads. */
export function recipeCost(
  parts: readonly { itemId: string; amount: number }[],
  paid: ReadonlyMap<string, { amount: number; pricePaise: number }>,
): number | null {
  let sum = 0;
  for (const { itemId, amount } of parts) {
    const last = paid.get(itemId);
    if (last === undefined) return null;
    sum += costOf(amount, last);
  }
  return parts.length === 0 ? null : sum;
}
