import { priceForWeight } from '@flicker/money';
import type {
  Channel,
  ChosenItem,
  LineProblem,
  MenuCategory,
  MenuItem,
  PricedLine,
} from '@flicker/schemas';
import type { PriceSet } from './input';
import type { Item, Menu, TimedMenu } from './store';

const MINUTE_MS = 60_000;
/** India is 5 hours 30 minutes ahead of UTC all year. */
const INDIA_MINUTES = 330;

type Hours = Pick<TimedMenu, 'fromMinute' | 'toMinute' | 'days'>;

/** Whether a timed menu is on. The minute it ends at is no longer in it. */
export function isOnAt({ fromMinute, toMinute, days }: Hours, now: Date): boolean {
  const india = new Date(now.getTime() + INDIA_MINUTES * MINUTE_MS);
  const today = india.getUTCDay();
  const minute = india.getUTCHours() * 60 + india.getUTCMinutes();
  if (fromMinute < toMinute)
    return days.includes(today) && minute >= fromMinute && minute < toMinute;
  // Past midnight it still belongs to the evening it started on.
  const yesterday = (today + 6) % 7;
  return (
    (days.includes(today) && minute >= fromMinute) ||
    (days.includes(yesterday) && minute < toMinute)
  );
}

/** What pricing and reading need to look up again and again. */
export function lookUp(menu: Menu, now: Date) {
  const items = new Map(menu.items.filter((i) => !i.archived).map((i) => [i.id, i]));
  const taxes = new Map(menu.taxes.map((x) => [x.id, x.taxClass]));
  const timed = new Set<string>();
  const onNow = new Set<string>();
  for (const hours of menu.timedMenus) {
    const on = isOnAt(hours, now);
    for (const id of hours.itemIds) {
      timed.add(id);
      if (on) onNow.add(id);
    }
  }
  return {
    item: (id: string) => items.get(id),
    taxClass(item: Item): string {
      const found = taxes.get(item.taxId);
      if (found === undefined) throw new Error('A menu item has no tax');
      return found;
    },
    /** An item in no timed menu is always on. */
    isOn: (item: Item) => !timed.has(item.id) || onNow.has(item.id),
    /** This outlet sells it, and all that a combo consists of. */
    isSoldHere: (item: Item) =>
      item.leftOut !== true && item.parts.every((p) => items.get(p.itemId)?.leftOut !== true),
  };
}
type LookUp = ReturnType<typeof lookUp>;

export function priceOn(prices: PriceSet, channel: Channel): number {
  if (channel === 'parcel') return prices.parcelPaise ?? prices.pricePaise;
  if (channel === 'delivery') return prices.deliveryPaise ?? prices.pricePaise;
  return prices.pricePaise;
}

/** Marked itself, or nothing is left of its sizes or of a choice it cannot be ordered without. */
const isOut = (item: Item) =>
  item.soldOut ||
  (item.variants.length > 0 && item.variants.every((v) => v.soldOut)) ||
  item.groups.some((g) => g.min > 0 && g.choices.every((c) => c.soldOut));

/** The item itself and the parts of a combo that are out. Empty when it can be sold. */
export function outIds(item: Item, find: LookUp['item']): string[] {
  const parts = item.parts.map((p) => find(p.itemId));
  return [item, ...parts].flatMap((i) => (i !== undefined && isOut(i) ? [i.id] : []));
}

function partsOf(item: Item, find: LookUp['item']): PricedLine['parts'] {
  return item.parts.map(({ itemId, count }) => {
    const part = find(itemId);
    // Archiving a part of a combo is refused, so this cannot be a normal state.
    if (part === undefined) throw new Error('A combo has a part that is not on the menu');
    return { itemId, categoryId: part.categoryId, name: part.name, count };
  });
}

/** Only what this outlet sells. */
export function soldHere(menu: Menu): Menu {
  const gone = new Set(menu.items.filter((i) => i.leftOut === true).map((i) => i.id));
  if (gone.size === 0) return menu;
  for (const item of menu.items) {
    if (item.parts.some((p) => gone.has(p.itemId))) gone.add(item.id);
  }
  return {
    ...menu,
    items: menu.items.filter((i) => !gone.has(i.id)),
    timedMenus: menu.timedMenus.map((m) => ({
      ...m,
      itemIds: m.itemIds.filter((id) => !gone.has(id)),
    })),
  };
}

/** The menu that is on now, as other docks and diners get it. */
export function menuNow(
  menu: Menu,
  channel: Channel,
  now: Date,
  photoUrl: (photoId: string) => string,
): MenuCategory[] {
  const find = lookUp(menu, now);
  const byCategory = new Map<string, MenuItem[]>();
  for (const item of menu.items) {
    if (item.archived || !item.channels.includes(channel)) continue;
    if (!find.isOn(item) || !find.isSoldHere(item)) continue;
    const shown: MenuItem = {
      itemId: item.id,
      name: item.name,
      description: item.description,
      photoUrl: item.photoId === null ? null : photoUrl(item.photoId),
      diet: item.diet,
      soldBy: item.soldBy,
      unitPaise: item.prices === null ? null : priceOn(item.prices, channel),
      variants: item.variants.map((v) => ({
        variantId: v.id,
        name: v.name,
        unitPaise: priceOn(v, channel),
        soldOut: v.soldOut,
      })),
      groups: item.groups.map((g) => ({
        groupId: g.id,
        name: g.name,
        min: g.min,
        max: g.max,
        choices: g.choices.map((c) => ({
          choiceId: c.id,
          name: c.name,
          unitPaise: c.pricePaise,
          soldOut: c.soldOut,
        })),
      })),
      parts: partsOf(item, find.item),
      taxClass: find.taxClass(item),
      soldOut: outIds(item, find.item).length > 0,
    };
    const list = byCategory.get(item.categoryId);
    if (list === undefined) byCategory.set(item.categoryId, [shown]);
    else list.push(shown);
  }
  return menu.categories.flatMap(({ id, name }) => {
    const items = byCategory.get(id);
    return items === undefined ? [] : [{ categoryId: id, name, items }];
  });
}

/** What one chosen item costs now, or everything that is wrong with it. */
export function priceLine(
  chosen: ChosenItem,
  channel: Channel,
  find: LookUp,
): PricedLine | LineProblem[] {
  const { lineId, amount } = chosen;
  const item = find.item(chosen.itemId);
  if (!item?.channels.includes(channel) || !find.isSoldHere(item))
    return [{ lineId, problem: 'not_on_menu' }];
  if (!find.isOn(item)) return [{ lineId, problem: 'not_on_now' }];

  const bad: LineProblem[] = [{ lineId, problem: 'bad_choice' }];
  if ((item.soldBy === 'piece') !== (amount.unit === 'piece')) return bad;
  const variant = item.variants.find((v) => v.id === chosen.variantId);
  if (chosen.variantId !== null && variant === undefined) return bad;
  const base = variant ?? item.prices;
  if (base === null) return bad;

  const wanted = new Map(chosen.choices.map((c) => [c.choiceId, c.count]));
  const choices: PricedLine['choices'] = [];
  const out = outIds(item, find.item);
  if (variant?.soldOut) out.push(variant.id);
  for (const group of item.groups) {
    let picked = 0;
    for (const choice of group.choices) {
      const count = wanted.get(choice.id);
      if (count === undefined) continue;
      wanted.delete(choice.id);
      picked += count;
      if (choice.soldOut) out.push(choice.id);
      choices.push({ name: choice.name, count, unitPaise: choice.pricePaise });
    }
    if (picked < group.min || picked > group.max) return bad;
  }
  // Anything left belongs to another item, or was archived.
  if (wanted.size > 0) return bad;
  const unitPaise =
    priceOn(base, channel) + choices.reduce((sum, c) => sum + c.count * c.unitPaise, 0);
  // More than any contract can carry: hundreds of the dearest extras on one plate.
  if (unitPaise > 1_000_000_000) return bad;
  if (out.length > 0) return out.map((soldOutId) => ({ lineId, problem: 'sold_out', soldOutId }));

  return {
    lineId,
    itemId: item.id,
    categoryId: item.categoryId,
    name: item.name,
    variantName: variant?.name ?? null,
    choices,
    parts: partsOf(item, find.item),
    amount,
    unitPaise,
    linePaise:
      amount.unit === 'piece' ? unitPaise * amount.count : priceForWeight(unitPaise, amount.grams),
    taxClass: find.taxClass(item),
    note: chosen.note,
  };
}
