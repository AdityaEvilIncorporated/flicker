import { NOT_STORABLE, recordId, storable } from '@flicker/schemas';
import { z } from 'zod';
import { EXPENSE_KINDS, PAID_BY } from '../figures';

const id = recordId.toLowerCase();
const words = z.string().trim().min(1).max(120).refine(storable, NOT_STORABLE);
/** One crore rupees: more is a slip of the finger. */
const amountPaise = z.int().min(1).max(1_000_000_000);

export const monthInput = z.strictObject({
  month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/),
});
export const tallyInput = monthInput.extend({ part: z.enum(['ledgers', 'vouchers']) });

export const expenseInput = z.strictObject({
  day: z.iso.date(),
  kind: z.enum(EXPENSE_KINDS),
  amountPaise,
  paidBy: z.enum(PAID_BY),
  note: words.nullable(),
  photoId: id.nullable(),
});
export type ExpenseInput = z.output<typeof expenseInput>;
export const reasonInput = z.strictObject({ reason: words });

export const limitInput = z.strictObject({ limitPaise: z.int().min(0).max(1_000_000_000) });
export const owedInput = z.strictObject({ amountPaise, note: words });
export const paidInput = z.strictObject({
  amountPaise,
  /** What they owe as the screen shows it, so that nobody takes the same money down twice. */
  owesPaise: z.int().min(0),
  paidBy: z.enum(PAID_BY),
  note: words.nullable(),
});
export const chargeInput = z.strictObject({
  customerId: id,
  amountPaise,
  duePaise: z.int().min(0),
  approvalId: id.nullable(),
});
export const offInput = z.strictObject({ customerId: id });
