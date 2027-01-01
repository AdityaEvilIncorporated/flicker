/** What the stock screens read from the server, and small words for it. Nothing here runs there. */
import type { DeviceRecord } from '@flicker/dock-sdk/ui';
import { businessDate, formatPaise } from '@flicker/money';
import type { CountBody, WasteBody } from '../offline-bodies';
import { isLow, type Unit } from '../rules';

export const STOCK_PATH = '/api/docks/stock';
export const ITEMS_PATH = `${STOCK_PATH}/items`;
export const LIST_HREF = '#/d/stock/list';
export const PURCHASES_HREF = '#/d/stock/purchases';
export const RECIPES_HREF = '#/d/stock/recipes';
export const itemHref = (id: string) => `${LIST_HREF}/item/${id}`;
export const COUNT_KIND = 'stock.count';
export const WASTE_KIND = 'stock.waste';

export interface Item {
  readonly id: string;
  readonly name: string;
  readonly unit: Unit;
  readonly low: number | null;
  readonly amount: number;
  readonly isLow: boolean;
  readonly isArchived: boolean;
  readonly countedAt: string | null;
}
export interface Items {
  readonly items: readonly Item[];
}

/** What is there, with what this device saved and the server has not heard of yet. */
export function withUnsent(items: readonly Item[], records: readonly DeviceRecord[]): Item[] {
  const now = new Map(items.map((one) => [one.id, one]));
  const put = (id: string, change: (item: Item) => Partial<Item>) => {
    const item = now.get(id);
    if (item === undefined) return;
    const next = { ...item, ...change(item) };
    now.set(id, { ...next, isLow: isLow(next) });
  };
  for (const { kind, state, body, madeAt } of records) {
    if (state !== 'waiting') continue;
    if (kind === COUNT_KIND) {
      for (const { itemId, amount } of (body as CountBody).counts) {
        put(itemId, () => ({ amount, countedAt: madeAt }));
      }
    } else if (kind === WASTE_KIND) {
      const { itemId, amount } = body as WasteBody;
      put(itemId, (item) => ({ amount: item.amount - amount }));
    }
  }
  return [...now.values()];
}
export const unsentCount = (records: readonly DeviceRecord[] | undefined) =>
  records?.filter((one) => one.state === 'waiting' && one.kind.startsWith('stock.')).length ?? 0;

export const nameKey = (text: string) => text.trim().toLowerCase().replaceAll(/\s+/g, ' ');

export const rupees = (paise: number) => formatPaise(paise).replace(/\.00$/, '');
/** What somebody typed, in paise. Undefined when it is no amount. */
export function readRupees(text: string): number | undefined {
  const clean = text.replaceAll(',', '').trim();
  return /^\d{1,7}(\.\d{1,2})?$/.test(clean) ? Math.round(Number(clean) * 100) : undefined;
}

const inIndia = { timeZone: 'Asia/Kolkata' } as const;
export const today = () => businessDate(new Date());
const clockText = (at: string) =>
  new Date(at).toLocaleTimeString('en-IN', { ...inIndia, hour: 'numeric', minute: '2-digit' });
export const dateText = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString('en-IN', {
    ...{ timeZone: 'UTC', day: 'numeric', month: 'short' },
    ...(day.slice(0, 4) === today().slice(0, 4) ? {} : { year: 'numeric' }),
  });
export const dayText = (day: string) => (day === today() ? 'Today' : dateText(day));
/** The time, and the day too unless it was today. */
export function whenText(at: string): string {
  const day = businessDate(new Date(at));
  return day === today() ? clockText(at) : `${dateText(day)}, ${clockText(at)}`;
}
