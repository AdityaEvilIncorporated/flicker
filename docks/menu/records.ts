import type { ItemInput, TimedMenuInput } from './api/input';

/**
 * What the server and the screens both need to know about a change made without internet. Plain
 * functions: it runs in both, so nothing here may import either.
 */

/** An item as it is read, with whatever else comes along. */
interface ItemLike extends Omit<Readonly<ItemInput>, 'channels' | 'variants' | 'groups' | 'parts'> {
  readonly channels: readonly ItemInput['channels'][number][];
  readonly variants: readonly ItemInput['variants'][number][];
  readonly groups: readonly (Omit<ItemInput['groups'][number], 'choices'> & {
    readonly choices: readonly ItemInput['groups'][number]['choices'][number][];
  })[];
  readonly parts: readonly ItemInput['parts'][number][];
}

/** The item in the shape its screen saves it: without its marks and its version. */
export const itemRecord = (item: ItemLike): ItemInput => ({
  categoryId: item.categoryId,
  taxId: item.taxId,
  photoId: item.photoId,
  name: item.name,
  description: item.description,
  diet: item.diet,
  soldBy: item.soldBy,
  channels: [...item.channels],
  prices: item.prices,
  variants: item.variants.map(({ id, name, pricePaise, parcelPaise, deliveryPaise }) => ({
    id,
    name,
    pricePaise,
    parcelPaise,
    deliveryPaise,
  })),
  groups: item.groups.map(({ id, name, min, max, choices }) => ({
    id,
    name,
    min,
    max,
    choices: choices.map((c) => ({ id: c.id, name: c.name, pricePaise: c.pricePaise })),
  })),
  parts: item.parts.map(({ itemId, count }) => ({ itemId, count })),
});

export const timedRecord = (t: {
  readonly name: string;
  readonly fromMinute: number;
  readonly toMinute: number;
  readonly days: readonly number[];
  readonly itemIds: readonly string[];
}): TimedMenuInput => ({
  name: t.name,
  fromMinute: t.fromMinute,
  toMinute: t.toMinute,
  days: [...t.days],
  itemIds: [...t.itemIds],
});

type Fields = Readonly<Record<string, unknown>>;
const isFields = (v: unknown): v is Fields =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** What an entry of a list goes by: its own id, or the item it stands for in a combo. */
const keyOf = (entry: unknown): unknown =>
  isFields(entry) ? (entry['id'] ?? entry['itemId']) : entry;
const isPlain = (list: readonly unknown[]) => !list.some(isFields);

/** Whether two records say the same. The order of days, channels and item ids means nothing. */
export function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return isPlain(a)
      ? a.every((entry) => b.includes(entry))
      : a.every((entry, i) => same(entry, b[i]));
  }
  if (isFields(a) && isFields(b)) {
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) => same(a[k], b[k]));
  }
  return a === b;
}

/** Something the change is about has been taken away meanwhile. */
class Gone extends Error {}

function merged(now: unknown, was: unknown, mine: unknown): unknown {
  if (same(was, mine)) return now;
  if (same(now, was)) return mine;
  if (isFields(now) && isFields(was) && isFields(mine)) {
    return Object.fromEntries(
      Object.keys(mine).map((k) => [k, merged(now[k], was[k], mine[k])] as const),
    );
  }
  if (Array.isArray(now) && Array.isArray(was) && Array.isArray(mine)) {
    const [wasBy, mineBy, nowBy] = [was, mine, now].map(
      (list: unknown[]) => new Map(list.map((entry) => [keyOf(entry), entry])),
    ) as [Map<unknown, unknown>, Map<unknown, unknown>, Map<unknown, unknown>];
    for (const [key, entry] of mineBy) {
      if (wasBy.has(key) && !nowBy.has(key) && !same(entry, wasBy.get(key))) throw new Gone();
    }
    return [
      ...now
        .filter((entry) => mineBy.has(keyOf(entry)) || !wasBy.has(keyOf(entry)))
        .map((entry: unknown) => {
          const key = keyOf(entry);
          if (!mineBy.has(key)) return entry;
          // Both added the same one: there is no earlier value, so this change's counts.
          return wasBy.has(key) ? merged(entry, wasBy.get(key), mineBy.get(key)) : mineBy.get(key);
        }),
      ...mine.filter((entry) => !wasBy.has(keyOf(entry)) && !nowBy.has(keyOf(entry))),
    ];
  }
  return mine;
}

/**
 * The record as it is now, with only what a person changed put on it: `was` is what they saw and
 * `mine` what they made of it. Undefined when a part they changed is no longer there.
 */
export function putOnto<R extends object>(now: R, was: R, mine: R): R | undefined {
  try {
    return merged(now, was, mine) as R;
  } catch (err) {
    if (err instanceof Gone) return undefined;
    throw err;
  }
}
