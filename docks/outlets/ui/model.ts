/** Addresses, words and prices for the outlet screens. Nothing here runs on the server. */
import { ServerError } from '@flicker/dock-sdk/ui';
import { businessDate, formatPaise, parseRupees } from '@flicker/money';
import type { OutletMenuItem, OutletPrices } from '@flicker/schemas';
import type { OutletView, PeriodKind } from '../figures';
import { spanOf } from '../figures';

export const OUTLETS_PATH = '/api/docks/outlets';
export const LIST_HREF = '#/d/outlets/outlets';
export const outletHref = (id: string) => `${LIST_HREF}/${id}`;
export const pricesHref = (id: string) => `${LIST_HREF}/${id}/prices`;
export const allHref = (from: string, targetId: string) => `${LIST_HREF}/${from}/all/${targetId}`;
export const compareHref = (kind: PeriodKind, day: string) => `#/d/outlets/compare/${kind}/${day}`;

export interface Outlets {
  outlets: OutletView[];
}
export interface OutletMenu {
  categories: { categoryId: string; name: string; items: OutletMenuItem[] }[];
}
/** Who follows the price of the menu, and who has their own. */
export interface PriceEverywhere {
  name: string;
  size: string | null;
  soldBy: 'piece' | 'weight';
  shared: OutletPrices;
  outlets: { outletId: string; name: string; own: OutletPrices | null }[];
}

// What the server refuses

export interface Refusal {
  reason: string;
  open?: { dockId: string; name: string; total: number; items: string[] }[];
  devices?: string[];
  most?: number;
}
export const refusalOf = (error: unknown): Refusal | undefined =>
  error instanceof ServerError
    ? (error.body as { refusal?: Refusal } | undefined)?.refusal
    : undefined;

const REFUSALS: Readonly<Record<string, string>> = {
  changed_by_someone: 'Somebody changed a price just now. Look at the prices again.',
  last_open: 'This is the only open outlet, so it cannot be closed.',
  name_taken: 'There is an outlet with this name already.',
  not_available: 'Menu is switched off, so prices cannot be changed.',
  not_found: 'This dish is not on the menu any more.',
};
export const refusalText = ({ reason, most }: Refusal): string =>
  reason === 'too_many'
    ? `There can be ${most} outlets at most.`
    : (REFUSALS[reason] ?? 'That could not be saved.');

// Prices

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
/** For a price box: "140" or "140.50", without the sign. */
const priceText = (paise: number | null) =>
  paise === null ? '' : String(paise / 100).replace(/^(\d+\.\d)$/, '$10');
const MAX_PRICE_PAISE = 10_000_000;
/** Null when the box is empty, undefined when it does not hold a price. */
function readPrice(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const paise = parseRupees(text.trim());
  return paise === null || paise < 0 || paise > MAX_PRICE_PAISE ? undefined : paise;
}

export interface Typed {
  price: string;
  parcel: string;
  delivery: string;
}
export const typedOf = (prices: OutletPrices | null): Typed => ({
  price: priceText(prices?.pricePaise ?? null),
  parcel: priceText(prices?.parcelPaise ?? null),
  delivery: priceText(prices?.deliveryPaise ?? null),
});
export const NOT_A_PRICE = 'Type a price, such as 140 or 140.50.';

/** What was typed: prices, null when every box is empty, or what is wrong with which box. */
export function readTyped(typed: Typed): {
  prices?: OutletPrices | null;
  wrong: Partial<Record<keyof Typed, string>>;
} {
  const [pricePaise, parcelPaise, deliveryPaise] = [
    readPrice(typed.price),
    readPrice(typed.parcel),
    readPrice(typed.delivery),
  ];
  const wrong: Partial<Record<keyof Typed, string>> = {
    ...(pricePaise === undefined ? { price: NOT_A_PRICE } : {}),
    ...(parcelPaise === undefined ? { parcel: NOT_A_PRICE } : {}),
    ...(deliveryPaise === undefined ? { delivery: NOT_A_PRICE } : {}),
  };
  if (pricePaise === undefined || parcelPaise === undefined || deliveryPaise === undefined) {
    return { wrong };
  }
  if (pricePaise === null) {
    return parcelPaise === null && deliveryPaise === null
      ? { prices: null, wrong }
      : { wrong: { price: 'Type this price too.' } };
  }
  return { prices: { pricePaise, parcelPaise, deliveryPaise }, wrong };
}

export const samePrices = (a: OutletPrices | null, b: OutletPrices | null) =>
  a === null || b === null
    ? a === b
    : a.pricePaise === b.pricePaise &&
      a.parcelPaise === b.parcelPaise &&
      a.deliveryPaise === b.deliveryPaise;

/** "₹140", and the prices for parcel and delivery where they differ. */
export function pricesText({ pricePaise, parcelPaise, deliveryPaise }: OutletPrices): string {
  const others = [
    ...(parcelPaise === null || parcelPaise === pricePaise
      ? []
      : [`parcel ${rupees(parcelPaise)}`]),
    ...(deliveryPaise === null || deliveryPaise === pricePaise
      ? []
      : [`delivery ${rupees(deliveryPaise)}`]),
  ];
  return [rupees(pricePaise), ...others].join(', ');
}

/** What a list shows at the end of a dish: its price, or the lowest of its sizes. */
export function shownPrice({ prices, soldBy }: OutletMenuItem): string {
  const all = prices.map((p) => (p.own ?? p.shared).pricePaise);
  const text = rupees(Math.min(...all));
  return `${new Set(all).size > 1 ? 'from ' : ''}${text}${soldBy === 'weight' ? ' per kg' : ''}`;
}

// Days

export const today = () => businessDate(new Date());
const say = (day: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', { timeZone: 'UTC', ...options });
export const dateText = (at: string) =>
  say(businessDate(new Date(at)), { day: 'numeric', month: 'long', year: 'numeric' });

export const KINDS: readonly { value: PeriodKind; label: string }[] = [
  { value: 'day', label: 'Day' },
  { value: 'week', label: 'Week' },
  { value: 'month', label: 'Month' },
];

/** The period and the day in it that an address means. Today where it means none. */
export function readPeriod(rest: string, now: string): { kind: PeriodKind; day: string } {
  const [kind, day = ''] = rest.split('/');
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day));
  return {
    kind: KINDS.find((k) => k.value === kind)?.value ?? 'day',
    day: isDay && day <= now ? day : now,
  };
}

/** "Today", "Friday 1 January", "28 December to 3 January" or "January 2027". */
export function periodText(kind: PeriodKind, day: string, now: string): string {
  const { fromDay, toDay } = spanOf(kind, day);
  const year = toDay.slice(0, 4) === now.slice(0, 4) ? {} : ({ year: 'numeric' } as const);
  if (kind === 'month') return say(day, { month: 'long', year: 'numeric' });
  if (kind === 'week') {
    const date = { day: 'numeric', month: 'long' } as const;
    return `${say(fromDay, date)} to ${say(toDay, { ...date, ...year })}`;
  }
  return day === now
    ? 'Today'
    : say(day, { weekday: 'long', day: 'numeric', month: 'long', ...year });
}
