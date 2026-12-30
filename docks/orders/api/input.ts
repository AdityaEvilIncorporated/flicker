import { pageInput } from '@flicker/dock-sdk';
import { priceForWeight, readTaxClass } from '@flicker/money';
import { chosenItem, displayName, orderStage, taxClass, type OrderLine } from '@flicker/schemas';
import { z } from 'zod';
import { paidMethod } from '../offline-bodies';
import { amountPaise, beginning, id, letter, linesOf, moment, token } from '../offline-bodies';

export {
  amountPaise,
  letter,
  offlineCancel,
  offlineLines,
  offlineOrder,
  offlinePaid,
  offlineStage,
  token,
} from '../offline-bodies';

const { amount, note } = chosenItem.shape;
/** Rs 1,00,000 for one piece or one kilogram, as in Menu. */
const MAX_PRICE_PAISE = 10_000_000;

const forKitchen = {
  course: z.int().min(1).max(9).nullable().default(null),
  hold: z.boolean().default(false),
};

/** Something from the menu. The price is worked out here, so it cannot carry one. */
const menuLine = z.strictObject({ ...chosenItem.shape, ...forKitchen });
/** Something staff typed, with its price for one piece or one kilogram. */
const typedLine = z.strictObject({
  lineId: id,
  typed: z.strictObject({
    name: displayName,
    unitPaise: z.int().min(0).max(MAX_PRICE_PAISE),
    taxClass: taxClass
      .refine((code) => readTaxClass(code) !== null, 'Not a tax this app knows')
      .nullable(),
  }),
  amount,
  note,
  ...forKitchen,
});
export type MenuLine = z.output<typeof menuLine>;
export type TypedLine = z.output<typeof typedLine>;

const newLines = linesOf(
  z
    .union([menuLine, typedLine])
    .refine((l) => !l.hold || l.course !== null, 'Only a line with a course can be held'),
);

export function toTypedOrderLine({ typed, course, hold, ...line }: TypedLine): OrderLine {
  const { unitPaise } = typed;
  return {
    ...line,
    ...typed,
    itemId: null,
    categoryId: null,
    variantName: null,
    choices: [],
    parts: [],
    linePaise:
      line.amount.unit === 'piece'
        ? unitPaise * line.amount.count
        : priceForWeight(unitPaise, line.amount.grams),
    course,
    hold,
  };
}

export const newOrder = z
  .strictObject({
    id,
    ...beginning,
    /** `sittingId` starts a sitting if nobody sits there yet, otherwise the order joins theirs. */
    table: z.strictObject({ tableId: id, sittingId: id }).nullable().default(null),
    lines: newLines,
    /** What the screen shows for these lines. If it is not what they cost, nothing is saved. */
    totalPaise: amountPaise,
    token: token.nullable().default(null),
    /** Kept back as a draft: the kitchen hears nothing until it is placed. */
    draft: z.boolean().default(false),
    remindAt: moment.nullable().default(null),
    /** To try things out. Marked as practice everywhere, and never counted. */
    practice: z.boolean().default(false),
  })
  .refine((o) => o.table === null || o.phone === null, 'A phone order has no table')
  .refine((o) => o.table === null || o.channel === 'dine_in', 'An order at a table is eaten there')
  .refine((o) => o.table === null || o.token === null, 'An order at a table has no token')
  .refine((o) => !o.draft || o.token === null, 'A held order gets its token when it is placed')
  .refine((o) => o.draft || o.remindAt === null, 'Only a held order has a reminder')
  .refine(
    (o) => !o.practice || (o.table === null && o.phone === null && !o.draft && o.token === null),
    'A practice order has no table, phone number or token, and is not held',
  );
export type NewOrder = z.output<typeof newOrder>;

export const placeInput = z.strictObject({ token: token.nullable().default(null) });
export const addLinesInput = z.strictObject({ lines: newLines, totalPaise: amountPaise });
export const cancelInput = z.strictObject({
  reason: displayName,
  approvalId: id.nullable().default(null),
});
export const paidInput = z.strictObject({ totalPaise: amountPaise });
/** Several orders settled at once. Each gets a mark of its own, which its id makes happen once. */
export const paidTogetherInput = z.strictObject({
  method: paidMethod,
  orders: z
    .array(z.strictObject({ orderId: id, markId: id, totalPaise: amountPaise }))
    .min(1)
    .max(100)
    .refine((all) => new Set(all.map((o) => o.orderId)).size === all.length)
    .refine((all) => new Set(all.map((o) => o.markId)).size === all.length),
});
export const stageInput = z.strictObject({ stage: orderStage });
export const letterInput = z.strictObject({ letter });

export const listInput = pageInput.extend({ open: z.enum(['true', 'false']).default('true') });
