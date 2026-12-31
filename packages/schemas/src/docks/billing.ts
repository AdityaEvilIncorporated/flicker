import { z } from 'zod';
import { read, refusal, type Callable } from './call';
import { amountPaise, id, ids, moment, name } from './common';

/**
 * What Billing (D03) tells other docks about a bill: Payments, the punch card, rewards and games. A
 * bill never changes, so this is the bill with everything that came after it. No guest is on it.
 */
export const billSummary = z.strictObject({
  billId: id,
  number: z.string().min(1).max(30),
  /** What staff call it, such as a table's name. Null for what was typed without an order. */
  label: name.nullable(),
  issuedAt: moment,
  /** The day in India. */
  day: z.iso.date(),
  /** The device that made it, so also where. */
  deviceId: id,
  /** Every order that has a line on it. Empty for a typed bill. */
  orderIds: ids,
  /** As it was made. */
  totalPaise: amountPaise,
  /** The total, less a service charge that was taken off. 0 for a void bill. */
  payablePaise: amountPaise,
  /** Of `payablePaise`, what was given back since. */
  refundedPaise: amountPaise,
  discountPaise: amountPaise,
  /** It does not count, and what was on it can be billed again. */
  isVoid: z.boolean(),
  /** The bills that it corrects, the newest first. What was done for one of those was done for this. */
  replaces: ids,
  /** The bill that counts instead of it, if it was corrected or billed twice. */
  replacedBy: id.nullable(),
});
export type BillSummary = z.infer<typeof billSummary>;

export const billingCalls = {
  /** One bill, also a void one and also while Billing is off. */
  readBill: read(['staff', 'event'], z.strictObject({ billId: id }), billSummary, [
    refusal('not_found'),
  ]),

  /** The bills that count with a line of this order, the oldest first. Mostly none or one. */
  listOrderBills: read(
    ['staff', 'event'],
    z.strictObject({ orderId: id }),
    z.strictObject({ bills: z.array(billSummary) }),
    [],
  ),
};
export type BillingCalls = Callable<typeof billingCalls>;

/**
 * The record is always the bill. `changed`: it was voided, money was given back or its service charge
 * was taken off. A correction is `changed` for the old bill and `issued` for the new one. One that was
 * billed twice without internet is void from the start and is never `issued`.
 */
export const billingEvents = ['billing.bill.issued', 'billing.bill.changed'] as const;
