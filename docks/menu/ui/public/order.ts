import { formatPaise, priceForWeight } from '@flicker/money';
import type { PublicItem, PublicMenu, PublicPrices } from '../../client/public-menu';

/** What the person has picked. Ids only: names and prices are read from the menu as it is now. */
export interface Line {
  readonly key: string;
  readonly itemId: string;
  readonly variantId: string | null;
  /** Choice id and how many. */
  readonly choices: readonly (readonly [string, number])[];
  /** Pieces, or grams when the item is sold by weight. */
  readonly quantity: number;
}

export const GRAM_STEP = 250;
export const MAX_PIECES = 50;
export const MAX_GRAMS = 10_000;
/** A message longer than this does not arrive whole on every phone. */
export const MAX_LINES = 30;

/** Rupees without ".00", which a menu does not need. */
export const money = (paise: number) => formatPaise(paise).replace(/\.00$/, '');

/** The same thing picked twice is one line with both amounts, up to the most one line holds. */
export function withLine(lines: readonly Line[], line: Line, weighed = false): readonly Line[] {
  const same = lines.find((l) => l.key === line.key);
  if (!same) return lines.length < MAX_LINES ? [...lines, line] : lines;
  const most = weighed ? MAX_GRAMS : MAX_PIECES;
  const quantity = Math.min(same.quantity + line.quantity, most);
  return lines.map((l) => (l === same ? { ...l, quantity } : l));
}

/** A dish as it is, added from the menu with one tap. The key is the one that the item's own page gives it too. */
export const simpleLine = (item: PublicItem, quantity: number): Line => ({
  key: `${item.id} `,
  itemId: item.id,
  variantId: null,
  choices: [],
  quantity,
});

/** Nothing to choose, and the price on the menu is the one that counts: one tap is enough. */
export const oneTap = (item: PublicItem, atTable: boolean) =>
  item.unit === 'piece' &&
  item.variants.length === 0 &&
  item.groups.length === 0 &&
  canOrder(item, atTable) &&
  priceFor(item, atTable) === (item.price ?? item.parcel);

export interface PricedLine {
  readonly line: Line;
  readonly label: string;
  readonly quantity: string;
  readonly paise: number;
  readonly taxIncluded: boolean;
}

export const findItem = (menu: PublicMenu, id: string): PublicItem | undefined => {
  for (const category of menu.categories) {
    const found = category.items.find((i) => i.id === id);
    if (found) return found;
  }
  return undefined;
};

/** The price of an order: eating here when it comes from a table, else taking away. */
export const priceFor = (prices: PublicPrices, atTable: boolean) =>
  atTable ? prices.price : prices.parcel;

/** Whether it can go in this kind of order at all. */
export const canOrder = (item: PublicItem, atTable = false) =>
  !item.soldOut &&
  (item.variants.length === 0
    ? priceFor(item, atTable) !== null
    : item.variants.some((v) => priceFor(v, atTable) !== null && !v.soldOut));

/** The line at today's price, or null when it cannot be ordered as picked any more. */
export function priceLine(menu: PublicMenu, line: Line, atTable = false): PricedLine | null {
  const item = findItem(menu, line.itemId);
  if (!item || !canOrder(item, atTable)) return null;
  const variant = item.variants.find((v) => v.id === line.variantId);
  if (item.variants.length > 0 ? !variant || variant.soldOut : line.variantId !== null) return null;
  const unit = priceFor(variant ?? item, atTable);
  if (unit === null) return null;

  let extras = 0;
  const chosen: string[] = [];
  for (const group of item.groups) {
    let count = 0;
    for (const choice of group.choices) {
      const times = line.choices.find(([id]) => id === choice.id)?.[1] ?? 0;
      if (times === 0) continue;
      if (choice.soldOut) return null;
      count += times;
      extras += choice.price * times;
      chosen.push(times > 1 ? `${times} x ${choice.name}` : choice.name);
    }
    if (count < group.min || count > group.max) return null;
  }
  const known = new Set(item.groups.flatMap((g) => g.choices.map((c) => c.id)));
  if (line.choices.some(([id]) => !known.has(id))) return null;

  const weighed = item.unit === 'weight';
  const name = variant ? `${item.name} (${variant.name})` : item.name;
  return {
    line,
    label: chosen.length > 0 ? `${name} + ${chosen.join(', ')}` : name,
    quantity: amountText(item, line.quantity),
    paise: weighed ? priceForWeight(unit, line.quantity) : (unit + extras) * line.quantity,
    taxIncluded: item.taxIncluded,
  };
}

export const amountText = (item: PublicItem, quantity: number) =>
  item.unit === 'weight'
    ? quantity >= 1000
      ? `${quantity / 1000} kg`
      : `${quantity} g`
    : `${quantity} x`;

export interface Order {
  readonly lines: readonly PricedLine[];
  /** Picked earlier and gone from the menu since. */
  readonly gone: readonly Line[];
  readonly totalPaise: number;
  /** Tax comes on top of at least one line. */
  readonly plusTax: boolean;
}

export function priceOrder(menu: PublicMenu, lines: readonly Line[], atTable = false): Order {
  const priced: PricedLine[] = [];
  const gone: Line[] = [];
  for (const line of lines) {
    const found = priceLine(menu, line, atTable);
    if (found) priced.push(found);
    else gone.push(line);
  }
  return {
    lines: priced,
    gone,
    totalPaise: priced.reduce((sum, l) => sum + l.paise, 0),
    plusTax: priced.some((l) => !l.taxIncluded),
  };
}

/** "table 5", or the name alone when it already says table. */
const tableWords = (name: string) => (/^table\b/i.test(name) ? name : `table ${name}`);

/**
 * One line of plain text. A line break or a hidden direction mark in a name would let it pose as
 * another line of the order, and half a character pair would stop the address being made.
 */
export const plain = (text: string) =>
  text
    // No look-behind here: iPhones before iOS 16.4 could not load the page at all.
    .replace(/\p{Surrogate}/gu, '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001F\u007F-\u009F\u2028\u2029\u202A-\u202E\u2066-\u2069\s]+/g, ' ')
    .trim();

export function orderMessage(
  restaurant: string,
  order: Order,
  who: { readonly name: string; readonly time: string },
  table = '',
): string {
  const name = plain(who.name);
  return [
    table
      ? `Order for ${tableWords(plain(table))} at ${plain(restaurant)}`
      : `Takeaway order for ${plain(restaurant)}`,
    ...order.lines.map((l) => `${l.quantity} ${plain(l.label)}: ${money(l.paise)}`),
    `Total: ${money(order.totalPaise)}${order.plusTax ? ' plus tax' : ''}`,
    ...(!table && who.time ? [`Pickup time: ${plain(who.time)}`] : []),
    ...(name ? [`Name: ${name}`] : []),
  ].join('\n');
}

export const whatsappAddress = (digits: string, message: string) =>
  `https://wa.me/${digits}?text=${encodeURIComponent(message)}`;
