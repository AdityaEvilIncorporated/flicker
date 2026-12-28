import { pageInput } from '@flicker/dock-sdk';
import { priceForWeight, readTaxClass } from '@flicker/money';
import {
  channel,
  chosenItem,
  displayName,
  MAX_LINES,
  orderLine,
  orderPlace,
  orderStage,
  recordId,
  taxClass,
  type OrderLine,
} from '@flicker/schemas';
import { z } from 'zod';
import { MAX_NUMBER } from './rules';

/** Lower case, as Postgres gives it back, so that one id is always one text. */
const id = recordId.toLowerCase();
const moment = z.iso.datetime();
const { amount, note } = chosenItem.shape;
/** Whole paise, as far as sums stay exact. */
export const amountPaise = z.int().min(0).max(1_000_000_000_000);
/** Rs 1,00,000 for one piece or one kilogram, as in Menu. */
const MAX_PRICE_PAISE = 10_000_000;

const linesOf = <S extends z.ZodType<{ lineId: string }>>(line: S) =>
  z
    .array(line)
    .min(1)
    .max(MAX_LINES)
    .refine(
      (list) => new Set(list.map((l) => l.lineId)).size === list.length,
      'The same line is there twice',
    );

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

export const letter = z.string().regex(/^[A-HJ-NP-Z]{1,3}$/);
/** The number a device gave out. */
export const token = z.strictObject({
  day: z.iso.date(),
  letter,
  number: z.int().min(1).max(MAX_NUMBER),
});

const phone = z.strictObject({
  /** From the customer list. Their name and number stay there. */
  customerId: id.nullable(),
  pickupAt: moment.nullable(),
});

const beginning = {
  channel,
  phone: phone.nullable().default(null),
  note,
};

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
  })
  .refine((o) => o.table === null || o.phone === null, 'A phone order has no table')
  .refine((o) => o.table === null || o.channel === 'dine_in', 'An order at a table is eaten there')
  .refine((o) => o.table === null || o.token === null, 'An order at a table has no token')
  .refine((o) => !o.draft || o.token === null, 'A held order gets its token when it is placed')
  .refine((o) => o.draft || o.remindAt === null, 'Only a held order has a reminder');
export type NewOrder = z.output<typeof newOrder>;

export const placeInput = z.strictObject({ token: token.nullable().default(null) });
export const addLinesInput = z.strictObject({ lines: newLines, totalPaise: amountPaise });
export const cancelInput = z.strictObject({
  reason: displayName,
  approvalId: id.nullable().default(null),
});
export const paidInput = z.strictObject({ totalPaise: amountPaise });
export const stageInput = z.strictObject({ stage: orderStage });
export const letterInput = z.strictObject({ letter });

export const listInput = pageInput.extend({ open: z.enum(['true', 'false']).default('true') });

// What a device saves without internet and sends later. Its lines have the price that the device
// worked out. The id is the record's own.

export const offlineOrder = z
  .strictObject({
    ...beginning,
    token: token.nullable(),
    place: orderPlace.nullable(),
    lines: linesOf(orderLine),
  })
  .refine((o) => o.place === null || o.channel === 'dine_in', 'An order at a table is eaten there')
  .refine((o) => o.place === null || (o.token === null && o.phone === null))
  .refine((o) => o.place !== null || o.token !== null, 'An order without a table has a token');
export const offlineLines = z.strictObject({ orderId: id, lines: linesOf(orderLine) });
export const offlinePaid = z.strictObject({ orderId: id, amountPaise });
export const offlineStage = z.strictObject({ orderId: id, stage: orderStage });
