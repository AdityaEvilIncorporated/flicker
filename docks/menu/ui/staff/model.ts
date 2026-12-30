/** What `GET /api/docks/menu` answers, and small sums on it. Nothing here runs on the server. */
import { formatPaise, parseRupees } from '@flicker/money';
import type { ItemInput } from '../../api/input';

export const MENU_PATH = '/api/docks/menu';
export const ITEMS_HREF = '#/d/menu/items';
export const hrefTo = (rest: string) => (rest === '' ? ITEMS_HREF : `${ITEMS_HREF}/${rest}`);

export type Diet = 'veg' | 'egg' | 'non_veg';
export type Channel = 'dine_in' | 'parcel' | 'delivery';

export interface PriceSet {
  pricePaise: number;
  parcelPaise: number | null;
  deliveryPaise: number | null;
}
interface Marked {
  soldOut: boolean;
  soldOutAt: string | null;
}
/** What this device knows and the server's answer does not. */
export interface OnThisDevice {
  /** A change to it is only on this device. */
  unsent?: boolean;
  /** Its version is what the device expects, so a change must go by what it said before. */
  guessed?: boolean;
  /** The server does not have it at all. */
  onlyHere?: boolean;
}
export interface Category extends OnThisDevice {
  id: string;
  name: string;
  version: number;
}
export interface Tax {
  id: string;
  name: string;
  version: number;
  taxClass: string;
}
export interface TimedMenu extends OnThisDevice {
  id: string;
  name: string;
  version: number;
  fromMinute: number;
  toMinute: number;
  days: number[];
  itemIds: string[];
}
export interface Variant extends Marked, PriceSet {
  id: string;
  name: string;
}
export interface Choice extends Marked {
  id: string;
  name: string;
  pricePaise: number;
}
export interface Group {
  id: string;
  name: string;
  min: number;
  max: number;
  choices: Choice[];
}
export interface Part {
  itemId: string;
  count: number;
}
/** A change to an item that the server holds, because somebody else changed it too. */
export interface HeldChange {
  id: string;
  was: ItemInput;
  /** Undefined: the change was to archive it. */
  record: ItemInput | undefined;
}
export interface Item extends Marked, OnThisDevice {
  held?: HeldChange[];
  id: string;
  name: string;
  version: number;
  categoryId: string;
  taxId: string;
  photoId: string | null;
  description: string | null;
  diet: Diet;
  soldBy: 'piece' | 'weight';
  channels: Channel[];
  prices: PriceSet | null;
  variants: Variant[];
  groups: Group[];
  parts: Part[];
}
export interface Menu {
  revision: string | null;
  categories: Category[];
  taxes: Tax[];
  timedMenus: TimedMenu[];
  items: Item[];
  /** Changes that the server holds or refused. A manager has to look at them. */
  toCheck?: number;
}

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');

/** For a price box: "140" or "140.50", without the sign. */
export const priceText = (paise: number | null) =>
  paise === null ? '' : String(paise / 100).replace(/^(\d+\.\d)$/, '$10');

export const MAX_PRICE_PAISE = 10_000_000;

/** Null when the box is empty, undefined when it does not hold a price. */
export function readPrice(text: string): number | null | undefined {
  if (text.trim() === '') return null;
  const paise = parseRupees(text.trim());
  return paise === null || paise < 0 || paise > MAX_PRICE_PAISE ? undefined : paise;
}

export const basePaise = (item: Item) =>
  item.prices?.pricePaise ?? Math.min(...item.variants.map((v) => v.pricePaise));

export const isCombo = (item: Item) => item.parts.length > 0;

/** The server's rule: its own mark, no size left, or nothing left of a choice it cannot go without. */
const isOut = (item: Item) =>
  item.soldOut ||
  (item.variants.length > 0 && item.variants.every((v) => v.soldOut)) ||
  item.groups.some((g) => g.min > 0 && g.choices.every((c) => c.soldOut));

/** Also a combo while one of its parts is out. */
export const outNow = (item: Item, items: readonly Item[]) =>
  isOut(item) ||
  item.parts.some(({ itemId }) => {
    const part = items.find((i) => i.id === itemId);
    return part !== undefined && isOut(part);
  });

/** What the parts of a combo cost one by one, in their cheapest size. */
export function separatePaise(parts: readonly Part[], items: readonly Item[]): number {
  return parts.reduce((sum, { itemId, count }) => {
    const item = items.find((i) => i.id === itemId);
    return sum + (item ? basePaise(item) * count : 0);
  }, 0);
}

export function taxLabel(tax: Tax | undefined): string {
  if (!tax) return 'Not chosen';
  if (tax.taxClass === 'exempt') return 'No tax';
  const found = /^(gst|vat)_(\d+)(_incl)?$/.exec(tax.taxClass);
  if (!found) return tax.name;
  const percent = found[1] === 'vat' ? Number(found[2]) / 100 : Number(found[2]);
  return `${percent}% ${found[1]?.toUpperCase()}${found[3] ? ', in price' : ''}`;
}

export const clock = (minute: number) =>
  `${String(Math.floor(minute / 60) % 24).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** India is 5 hours 30 minutes ahead of UTC all year. The same rule as the server's. */
export function isOnAt({ fromMinute, toMinute, days }: TimedMenu, now: Date): boolean {
  const india = new Date(now.getTime() + 330 * 60_000);
  const today = india.getUTCDay();
  const minute = india.getUTCHours() * 60 + india.getUTCMinutes();
  if (fromMinute < toMinute)
    return days.includes(today) && minute >= fromMinute && minute < toMinute;
  const yesterday = (today + 6) % 7;
  return (
    (days.includes(today) && minute >= fromMinute) ||
    (days.includes(yesterday) && minute < toMinute)
  );
}

/** "14:05" in India. */
export const atText = (ms: number) =>
  new Date(ms).toLocaleTimeString('en-GB', {
    timeZone: 'Asia/Kolkata',
    hour: '2-digit',
    minute: '2-digit',
  });

export const todayInIndia = () => new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

/** The same name to a person: capitals and spaces do not matter. */
export const nameKey = (name: string) =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();
