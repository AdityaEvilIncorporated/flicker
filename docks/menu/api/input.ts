import { readTaxClass } from '@flicker/money';
import {
  channel,
  displayName,
  menuItem,
  recordId,
  taxClass,
  NOT_STORABLE,
  storable,
} from '@flicker/schemas';
import { z } from 'zod';

/** Lower case, as Postgres gives it back, so that one id is always one text. */
const id = recordId.toLowerCase();

/** Rs 1,00,000. The menu file reader refuses the same prices. */
export const MAX_PRICE_PAISE = 10_000_000;
export const MAX_ITEMS = 2000;
export const MAX_CATEGORIES = 500;
export const MAX_TAXES = 50;
export const MAX_TIMED_MENUS = 100;
/**
 * With what was archived, which stays for ever because old orders name it. Far more than a
 * restaurant gets to, but adding and archiving in turns must not fill the disk.
 */
export const MOST_KEPT = {
  items: 10_000,
  categories: 2500,
  taxes: 250,
  timedMenus: 500,
  variants: 50_000,
  groups: 50_000,
  choices: 100_000,
} as const;
export const MAX_IMPORT_ROWS = 1000;
export const MAX_SIZES = 50;
export const MAX_GROUPS = 30;
export const MAX_CHOICES = 100;

const price = z.int().min(0).max(MAX_PRICE_PAISE);
const prices = {
  /** For one piece or one kilogram, eaten here. */
  pricePaise: price,
  /** Null: the same as `pricePaise`, also when that changes. */
  parcelPaise: price.nullable(),
  deliveryPaise: price.nullable(),
};
export const priceSet = z.strictObject(prices);
export type PriceSet = z.infer<typeof priceSet>;

const version = z.int().min(1);

export const categoryInput = z.strictObject({ name: displayName });
export const taxInput = z.strictObject({
  name: displayName,
  taxClass: taxClass.refine((code) => readTaxClass(code) !== null, 'Not a tax this app knows'),
});

const MINUTES_A_DAY = 1440;
export const timedMenuInput = z
  .strictObject({
    name: displayName,
    /** Minutes after midnight in India. Ending before it starts means it runs past midnight. */
    fromMinute: z
      .int()
      .min(0)
      .max(MINUTES_A_DAY - 1),
    toMinute: z.int().min(1).max(MINUTES_A_DAY),
    /** The days it starts on. 0 is Sunday. */
    days: z.array(z.int().min(0).max(6)).min(1).max(7).refine(noRepeats, 'A day is there twice'),
    itemIds: z.array(id).max(MAX_ITEMS).refine(noRepeats, 'An item is there twice'),
  })
  .refine((t) => t.fromMinute !== t.toMinute, 'It starts and ends at the same time');
export type TimedMenuInput = z.infer<typeof timedMenuInput>;

function noRepeats(list: readonly (string | number)[]): boolean {
  return new Set(list).size === list.length;
}
const named = (list: readonly { name: string }[]) =>
  noRepeats(list.map((entry) => nameKey(entry.name)));

/** Two names that differ only in capitals or spaces are the same name to a person. */
export const nameKey = (name: string) =>
  name.normalize('NFC').trim().replace(/\s+/g, ' ').toLowerCase();

const variantInput = z.strictObject({ id, name: displayName, ...prices });
const choiceInput = z.strictObject({ id, name: displayName, pricePaise: price });
const groupInput = z
  .strictObject({
    id,
    name: displayName,
    min: z.int().min(0).max(50),
    max: z.int().min(1).max(50),
    choices: z
      .array(choiceInput)
      .min(1)
      .max(MAX_CHOICES)
      .refine(named, 'Two choices have the same name'),
  })
  .refine((g) => g.min <= g.max, 'A group cannot need more than it allows');

/** An item as its screen saves it: whole, with the ids its variants and choices already have. */
export const itemInput = z
  .strictObject({
    categoryId: id,
    taxId: id,
    photoId: id.nullable(),
    name: displayName,
    description: menuItem.shape.description,
    diet: menuItem.shape.diet,
    soldBy: menuItem.shape.soldBy,
    channels: z.array(channel).min(1).max(3).refine(noRepeats, 'A channel is there twice'),
    /** Null when it has variants, which have their own. */
    prices: priceSet.nullable(),
    variants: z.array(variantInput).max(MAX_SIZES).refine(named, 'Two variants have the same name'),
    groups: z.array(groupInput).max(MAX_GROUPS),
    /** What a combo always contains. */
    parts: z
      .array(z.strictObject({ itemId: id, count: z.int().min(1).max(99) }))
      .max(50)
      .refine((parts) => noRepeats(parts.map((p) => p.itemId)), 'An item is there twice'),
  })
  .refine(
    (i) => (i.prices === null) === i.variants.length > 0,
    'An item has its own price or variants, not both',
  )
  .refine(
    (i) =>
      i.soldBy === 'piece' || i.groups.every((g) => g.choices.every((c) => c.pricePaise === 0)),
    'Choices of an item sold by weight cannot cost extra',
  )
  .refine((i) => i.soldBy === 'piece' || i.parts.length === 0, 'A combo is not sold by weight')
  .refine(
    (i) =>
      noRepeats([
        ...i.variants.map((v) => v.id),
        ...i.groups.flatMap((g) => [g.id, ...g.choices.map((c) => c.id)]),
      ]),
    'An id is there twice',
  );
export type ItemInput = z.infer<typeof itemInput>;

/** A new record also carries the id the device made for it. */
export const adding = <S extends z.ZodType>(record: S) => z.strictObject({ id, record });
/** An edit names the version it was made from, so that it never overwrites someone else's. */
export const editing = <S extends z.ZodType>(record: S) => z.strictObject({ version, record });
export const versionOnly = z.strictObject({ version });
export const restoreInput = z.strictObject({
  version,
  categoryId: id.optional(),
  taxId: id.optional(),
});
export const orderInput = z.strictObject({
  categoryIds: z.array(id).max(MAX_CATEGORIES).refine(noRepeats, 'A category is there twice'),
});
export const soldOutInput = z.strictObject({
  targetId: id,
  soldOut: z.boolean(),
  markedAt: z.iso.datetime(),
});

const importRow = z.strictObject({
  /** The line in the person's file, to point at when something is wrong. */
  line: z.int().min(1),
  category: displayName,
  item: displayName,
  /** Empty when the item has no sizes. */
  variant: z.string().trim().max(120).refine(storable, NOT_STORABLE),
  soldBy: menuItem.shape.soldBy,
  pricePaise: price.min(1),
  /** Null when the file does not say. */
  parcelPaise: price.min(1).nullable(),
  deliveryPaise: price.min(1).nullable(),
  diet: menuItem.shape.diet.nullable(),
  gstPercent: z.int().min(0).max(50).nullable(),
  addons: z.array(z.strictObject({ name: displayName, pricePaise: price })).max(100),
});
export type ImportRow = z.infer<typeof importRow>;

const importFields = {
  rows: z.array(importRow).min(1).max(MAX_IMPORT_ROWS),
  /** What the person chose for new items whose row does not say. Null: they were not asked. */
  defaults: z.strictObject({ taxId: id.nullable(), diet: menuItem.shape.diet.nullable() }),
};
export const importPreviewInput = z.strictObject({
  ...importFields,
  /** Rows left out because of a mistake. They are in the file, so they are not "not in the file". */
  leftOut: z
    .array(
      z.strictObject({
        category: z.string().max(2000),
        item: z.string().max(2000),
        variant: z.string().max(2000),
      }),
    )
    .max(MAX_IMPORT_ROWS),
});
export const importInput = z.strictObject({
  id,
  ...importFields,
  /** `revision` of the preview that the person agreed to. */
  revision: id.nullable(),
  /** Items and variants to archive, picked from the preview's `notInFile`. */
  archive: z
    .array(id)
    .max(MAX_IMPORT_ROWS * 10)
    .refine(noRepeats, 'An id is there twice'),
});
export type ImportInput = Pick<z.infer<typeof importInput>, 'rows' | 'defaults'>;
