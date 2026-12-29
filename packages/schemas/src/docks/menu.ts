import { NOT_STORABLE, storable } from '../base';
import { z } from 'zod';
import { change, readWhenOn, refusal, type Callable } from './call';
import {
  amount,
  amountPaise,
  channel,
  comboPart,
  id,
  linesOf,
  MAX_LINES,
  moment,
  name,
  noRepeats,
  note,
  pricedLine,
  taxClass,
  unitPrice,
} from './common';

const choiceGroup = z
  .strictObject({
    groupId: id,
    name,
    /** How many must and may be chosen, counting two of the same choice as two. */
    min: z.int().min(0).max(50),
    max: z.int().min(1).max(50),
    choices: z
      .array(z.strictObject({ choiceId: id, name, unitPaise: unitPrice, soldOut: z.boolean() }))
      .min(1)
      .max(100),
  })
  .refine((g) => g.min <= g.max, 'A group cannot need more than it allows');

export const menuItem = z
  .strictObject({
    itemId: id,
    name,
    description: z.string().trim().min(1).max(500).refine(storable, NOT_STORABLE).nullable(),
    photoUrl: z.string().min(1).max(500).nullable(),
    diet: z.enum(['veg', 'egg', 'non_veg']),
    soldBy: z.enum(['piece', 'weight']),
    /** For one piece or one kilogram. Null when the item has variants, which have their own. */
    unitPaise: unitPrice.nullable(),
    variants: z
      .array(z.strictObject({ variantId: id, name, unitPaise: unitPrice, soldOut: z.boolean() }))
      .max(50),
    groups: z.array(choiceGroup).max(30),
    /** What a combo always contains. Empty for any other item. */
    parts: z.array(comboPart).max(50),
    /** A code ending in `_incl` means the price already contains the tax. */
    taxClass,
    /** A combo is also sold out while one of its parts is. */
    soldOut: z.boolean(),
  })
  .refine(
    (i) => (i.unitPaise === null) === i.variants.length > 0,
    'An item has its own price or variants, not both',
  )
  .refine(
    (i) => i.soldBy === 'piece' || i.groups.every((g) => g.choices.every((c) => c.unitPaise === 0)),
    'Choices of an item sold by weight cannot cost extra',
  );
export type MenuItem = z.infer<typeof menuItem>;

export const menuCategory = z.strictObject({
  categoryId: id,
  name,
  items: z.array(menuItem).max(2000),
});
export type MenuCategory = z.infer<typeof menuCategory>;

/**
 * What someone wants, as a diner's phone may send it. It has no price: strict parsing refuses a
 * request that carries one.
 */
export const chosenItem = z.strictObject({
  /** Made by whoever adds the line. It stays the line's id on the order and in the kitchen. */
  lineId: id,
  itemId: id,
  variantId: id.nullable(),
  choices: z
    .array(z.strictObject({ choiceId: id, count: z.int().min(1).max(20) }))
    .max(50)
    .refine(
      noRepeats((c: { choiceId: string }) => c.choiceId),
      'The same choice is there twice',
    ),
  amount,
  note,
});
export type ChosenItem = z.infer<typeof chosenItem>;

/** Everything wrong with a list, not only the first thing. */
export const lineProblem = z.discriminatedUnion('problem', [
  /** `soldOutId` is the item, variant, choice or part of a combo that is out. */
  z.strictObject({ lineId: id, problem: z.literal('sold_out'), soldOutId: id }),
  /** The price, or the tax class that decides what is added to it. */
  z.strictObject({
    lineId: id,
    problem: z.literal('price_changed'),
    wasPaise: amountPaise,
    nowPaise: amountPaise,
    wasTaxClass: taxClass,
    nowTaxClass: taxClass,
  }),
  /** Outside the hours of its timed menu. */
  z.strictObject({ lineId: id, problem: z.literal('not_on_now') }),
  /** Archived, never there, or not sold this way. */
  z.strictObject({ lineId: id, problem: z.literal('not_on_menu') }),
  /** Too few or too many choices, a wrong variant, or pieces of something sold by weight. */
  z.strictObject({ lineId: id, problem: z.literal('bad_choice') }),
]);
export type LineProblem = z.infer<typeof lineProblem>;

export const menuCalls = {
  /** The whole menu that is on right now. Sold-out items are in it and marked. */
  readMenu: readWhenOn(
    ['staff', 'diner', 'event'],
    z.strictObject({ channel }),
    z.strictObject({ channel, categories: z.array(menuCategory).max(500) }),
    [],
  ),

  /**
   * Prices a list, or refuses all of it with every problem found.
   *
   * `agreed` holds what an earlier answer from this call said, kept by the asking dock on the server
   * and never taken from a phone. A line that now has another price or tax class is refused. Leave a
   * line out for its first price, when its amount or choices were edited, or once people have seen
   * the new price.
   */
  priceItems: readWhenOn(
    ['staff', 'diner', 'event'],
    z
      .strictObject({
        channel,
        items: linesOf(chosenItem),
        agreed: z
          .array(z.strictObject({ lineId: id, linePaise: amountPaise, taxClass }))
          .max(MAX_LINES)
          .refine(
            noRepeats((a: { lineId: string }) => a.lineId),
            'The same agreed line is there twice',
          ),
      })
      .refine(
        (v) => v.agreed.every((a) => v.items.some((i) => i.lineId === a.lineId)),
        'An agreed line is not in the list',
      ),
    z
      .strictObject({ lines: linesOf(pricedLine), totalPaise: amountPaise })
      .refine(
        (v) => v.totalPaise === v.lines.reduce((sum, l) => sum + l.linePaise, 0),
        'The total does not match the lines',
      ),
    [refusal('items_refused', { problems: z.array(lineProblem).min(1) })],
  ),

  /**
   * Marks an item, variant or choice sold out, or back. `markedAt` is when the person tapped: the
   * later mark wins, so the answer can differ from what was asked. A time in the future counts as
   * the server's now, or a device with a fast clock would block every later mark.
   */
  markSoldOut: change(
    ['staff'],
    { targetId: id, soldOut: z.boolean(), markedAt: moment },
    z.strictObject({ targetId: id, soldOut: z.boolean() }),
    [refusal('not_found')],
  ),
};
export type MenuCalls = Callable<typeof menuCalls>;

/** The record is the item, or the category for `menu.category.changed`. */
export const menuEvents = [
  'menu.item.changed',
  'menu.item.sold_out',
  'menu.item.back',
  'menu.category.changed',
] as const;
