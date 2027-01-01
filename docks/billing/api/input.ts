import { pageInput } from '@flicker/dock-sdk';
import { chosenItem, displayName } from '@flicker/schemas';
import { z } from 'zod';
import {
  amountPaise,
  billLine,
  billNumber,
  buyer,
  discount,
  financialYearText,
  id,
  label,
  MAX_BILL_LINES,
  MAX_ORDERS,
  reason,
  rulesShape,
  seriesText,
  serviceCharge,
  split,
} from '../offline-bodies';

/** Rs 1,00,000 for one piece or one kilogram, as in Menu and Orders. */
const MAX_PRICE_PAISE = 10_000_000;
const approvalId = id.nullable().default(null);

/** Something staff typed, with its price for one piece or one kilogram. */
const typedLine = z.strictObject({
  name: displayName,
  amount: chosenItem.shape.amount,
  unitPaise: z.int().min(0).max(MAX_PRICE_PAISE),
  /** Null: the restaurant's tax for typed items. */
  taxClass: billLine.shape.taxClass.nullable().default(null),
});

const contents = {
  /** What they ordered. Its items, prices and taxes come from Orders and not from the screen. */
  orderIds: z
    .array(id)
    .max(MAX_ORDERS)
    .refine((ids) => new Set(ids).size === ids.length, 'The same order is there twice')
    .default([]),
  lines: z.array(typedLine).max(200).default([]),
  label: label.default(null),
  discount: discount.default(null),
  serviceCharge: serviceCharge.default(null),
};
const somethingToBill = (b: { orderIds: readonly string[]; lines: readonly unknown[] }) =>
  b.orderIds.length + b.lines.length > 0;

export const previewInput = z
  .strictObject({
    ...contents,
    /** The bill that this one will be there instead of. */
    correctsBillId: id.nullable().default(null),
  })
  .refine(somethingToBill, 'Nothing to bill');
export type PreviewInput = z.output<typeof previewInput>;

export const newBill = z
  .strictObject({
    id,
    ...contents,
    number: billNumber,
    /** Only for a guest who has a GSTIN. */
    buyer: buyer.default(null),
    /** What the screen shows. If it is not what the bill comes to, nothing is saved. */
    totalPaise: amountPaise,
    /** For a discount above the limit: `discounts.give`, this bill's id and the discount. */
    approvalId,
    /**
     * What staff chose from Rewards. The discount is then exactly what it says, and needs no manager:
     * the restaurant set it. Rewards confirms it while the bill is saved.
     */
    offer: z.strictObject({ pickId: id }).nullable().default(null),
    /**
     * Voids another bill and puts this one in its place. The approval is for `bills.void`, the old
     * bill's id and its total.
     */
    corrects: z.strictObject({ billId: id, reason, approvalId }).nullable().default(null),
  })
  .refine(somethingToBill, 'Nothing to bill')
  .refine((b) => b.offer === null || b.discount !== null, 'An offer takes something off');
export type NewBill = z.output<typeof newBill>;

export const voidInput = z.strictObject({ reason, approvalId });
export const refundInput = z
  .strictObject({
    amountPaise: amountPaise.min(1),
    reason,
    /**
     * On a tax invoice: which lines get smaller, each by an amount with its tax. Together they are
     * the refund. Null: everything on the bill, in proportion.
     */
    lines: z
      .array(
        z.strictObject({
          position: z.int().min(1).max(MAX_BILL_LINES),
          amountPaise: amountPaise.min(1),
        }),
      )
      .min(1)
      .max(MAX_BILL_LINES)
      .refine((all) => new Set(all.map((l) => l.position)).size === all.length, 'A line twice')
      .nullable()
      .default(null),
    /** For `payments.reverse`, this refund's own id and its amount. */
    approvalId,
  })
  .refine(
    ({ amountPaise, lines }) =>
      lines === null || lines.reduce((sum, l) => sum + l.amountPaise, 0) === amountPaise,
    'The lines are not the amount',
  );
export const splitInput = z.strictObject({ split, payablePaise: amountPaise });
export const rulesInput = z.strictObject(rulesShape);

/** What the device remembers of its own numbers. Null: nothing, as on a new or emptied browser. */
export const numbersInput = z.strictObject({
  known: z
    .strictObject({
      series: seriesText,
      financialYear: financialYearText,
      /** The last number it gave out, 0 for none. */
      last: z.int().min(0).max(9_999_999),
    })
    .nullable(),
});

/** A month in India: 2026-12. */
export const usedInput = z.object({ month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/) });

/** The orders that a screen shows, up to a hundred, with commas between. */
export const billedInput = z.object({
  orders: z
    .string()
    .max(4_000)
    .transform((all) => all.split(','))
    .pipe(z.array(id).min(1).max(100)),
});

export const listInput = pageInput.extend({
  /** A day in India. */
  day: z.iso.date().optional(),
  orderId: id.optional(),
});

export { MAX_BILL_LINES };
