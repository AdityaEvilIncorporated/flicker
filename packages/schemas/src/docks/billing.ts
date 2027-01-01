import { z } from 'zod';
import { read, readWhenOn, refusal, type Callable } from './call';
import { amount, amountPaise, id, ids, moment, name, taxClass } from './common';
import { changeList, changesAfter, changesLimit, daySpan, hourCount, soldItem } from './sums';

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
  /** Null if that device is not known any more. */
  outletId: id.nullable(),
  /** Every order that has a line on it. Empty for a typed bill. */
  orderIds: ids,
  /** The same orders, with what their lines on it come to before discount and tax on top. */
  orders: z.array(z.strictObject({ orderId: id, linesPaise: amountPaise })).max(500),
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
  /**
   * Who pays how much, from the newest split, in its order. Together they are `payablePaise`.
   * Empty when it was never split, or what is to be paid changed since.
   */
  shares: z.array(z.strictObject({ index: z.int().min(0), payablePaise: amountPaise })).max(500),
  /** The bill that counts instead of it, if it was corrected or billed twice. */
  replacedBy: id.nullable(),
});
export type BillSummary = z.infer<typeof billSummary>;

/** A bill as its guests may read it on their own phone. Whom it is billed to is not on it. */
export const guestBill = z.strictObject({
  billId: id,
  number: z.string().min(1).max(30),
  /** The restaurant, as it is on the bill. */
  seller: z.string().min(1).max(200),
  issuedAt: moment,
  lines: z
    .array(
      z.strictObject({
        name: z.string().min(1).max(200),
        variantName: z.string().max(200).nullable(),
        choices: z.array(z.strictObject({ name: z.string(), count: z.int().min(1) })),
        amount,
        linePaise: amountPaise,
      }),
    )
    .max(500),
  subtotalPaise: amountPaise,
  discountPaise: amountPaise,
  /** Only if staff added it after the guest agreed. */
  serviceChargePaise: amountPaise,
  /** The service charge with its tax, if it was taken off again. */
  chargeOffPaise: amountPaise,
  /** `included`: the prices have it in them already, so it is not added. */
  taxes: z.array(
    z.strictObject({ name: z.string().min(1).max(40), paise: amountPaise, included: z.boolean() }),
  ),
  roundOffPaise: z.int(),
  /** What the rows before come to, without `included` taxes: what they pay. */
  payablePaise: amountPaise,
  refundedPaise: amountPaise,
});
export type GuestBill = z.infer<typeof guestBill>;

/** What can be done to a bill, as reports show it. */
export const billChange = z.enum([
  'discount',
  'void',
  /** Replaced by a bill with what was wrong put right. */
  'correction',
  /** Billed twice without internet. */
  'duplicate',
  'refund',
  /** Added by staff after the guest agreed. */
  'service_charge',
  'service_charge_off',
]);
export type BillChange = z.infer<typeof billChange>;

const taxed = {
  taxablePaise: amountPaise,
  cgstPaise: amountPaise,
  sgstPaise: amountPaise,
  vatPaise: amountPaise,
};

/** Of one tax class, with the service charge, which is on a bill like a dish. */
const ofClass = z.strictObject({ taxClass, ...taxed });
/** What the law wants to know of a bill or credit note for somebody with a GSTIN. */
const regime = z.enum(['regular', 'composition', 'unregistered']);
const businessPaper = {
  regime,
  number: z.string().min(1).max(30),
  day: z.iso.date(),
  buyerName: z.string().min(1).max(200),
  gstin: z.string().length(15),
  serviceCode: z.string().min(1).max(8),
  /** What `rows` come to, with the rounding. */
  totalPaise: amountPaise,
  roundOffPaise: z.int(),
  rows: z.array(ofClass),
};

export const billingCalls = {
  /** One bill, also a void one and also while Billing is off. */
  readBill: read(['staff', 'diner', 'event'], z.strictObject({ billId: id }), billSummary, [
    refusal('not_found'),
  ]),

  /**
   * The bills that count with a line of any of these orders, the oldest first, for the guests who had
   * them. The dock that asks first makes sure that the orders are those of the guest's own table.
   */
  readGuestBills: read(
    ['diner'],
    z.strictObject({ orderIds: ids.min(1) }),
    z.strictObject({ bills: z.array(guestBill) }),
    [],
  ),

  /**
   * How the restaurant is registered for GST, as Billing was told, also while it is off. Null when
   * nobody said it yet. Under the composition scheme no GST may be charged.
   */
  readRegime: read(
    ['staff', 'event'],
    z.strictObject({}),
    z.strictObject({ regime: regime.nullable() }),
    [],
  ),

  /** Up to 50 bills at once, in the order asked. One that is not there is left out. */
  readBills: read(
    ['staff', 'event'],
    z.strictObject({ billIds: ids.min(1).max(50) }),
    z.strictObject({ bills: z.array(billSummary) }),
    [],
  ),

  /** The bills that count with a line of this order, the oldest first. Mostly none or one. */
  listOrderBills: read(
    ['staff', 'event'],
    z.strictObject({ orderId: id }),
    z.strictObject({ bills: z.array(billSummary) }),
    [],
  ),

  /**
   * Bills by the day they were made, for reports. A void bill does not count on any day. What was
   * given back counts on the day it was given back, and does not change the day of its bill.
   */
  sumBillDays: read(
    ['staff', 'event'],
    daySpan,
    z.strictObject({
      rows: z.array(
        z.strictObject({
          day: z.iso.date(),
          bills: z.int().min(0),
          ...taxed,
          roundOffPaise: z.int(),
          /** The five before together. */
          totalPaise: amountPaise,
          /** Already taken off in `taxablePaise`. */
          discountPaise: amountPaise,
          /** Already in `taxablePaise`. */
          serviceChargePaise: amountPaise,
          refundedPaise: amountPaise,
          /** Service charge taken off later, with its tax. */
          chargeOffPaise: amountPaise,
        }),
      ),
    }),
    [],
  ),

  /**
   * Tax by tax class and kind of registration. `credited` is what credit notes of these days took off
   * again, whenever the bill was made.
   */
  sumTaxes: read(
    ['staff', 'event'],
    daySpan,
    z.strictObject({
      rows: z.array(
        z.strictObject({
          regime: z.enum(['regular', 'composition', 'unregistered']),
          taxClass,
          billed: z.strictObject(taxed),
          credited: z.strictObject(taxed),
        }),
      ),
    }),
    [],
  ),

  /**
   * All that the files for an accountant are made from. Bills for somebody with a GSTIN are there one by
   * one, everybody else's added up by day. A void bill is only counted, in `numbers`.
   */
  readTaxPapers: read(
    ['staff', 'event'],
    z.strictObject({ month: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/) }),
    z.strictObject({
      bills: z.array(z.strictObject({ billId: id, ...businessPaper })),
      notes: z.array(
        z.strictObject({ noteId: id, ...businessPaper, billNumber: z.string().min(1).max(30) }),
      ),
      /** Everybody else. */
      days: z.array(
        z.strictObject({
          day: z.iso.date(),
          bills: z.int().min(0),
          totalPaise: amountPaise,
          roundOffPaise: z.int(),
          notes: z.int().min(0),
          creditedPaise: amountPaise,
          creditedRoundOffPaise: z.int(),
          /** How many of these were made under the regular scheme, which alone files GSTR-1. */
          regularBills: z.int().min(0),
          regularNotes: z.int().min(0),
        }),
      ),
      rows: z.array(
        z.strictObject({
          day: z.iso.date(),
          regime: z.enum(['regular', 'composition', 'unregistered']),
          serviceCode: z.string().min(1).max(8),
          taxClass,
          billed: z.strictObject(taxed),
          credited: z.strictObject(taxed),
        }),
      ),
      /** Given back without a credit note, by a restaurant without a GSTIN. */
      refunds: z.array(z.strictObject({ day: z.iso.date(), amountPaise })),
      numbers: z.array(
        z.strictObject({
          kind: z.enum(['bill', 'credit_note']),
          first: z.string().min(1).max(30),
          last: z.string().min(1).max(30),
          issued: z.int().min(0),
          voided: z.int().min(0),
          /** Between them, and never on a bill. */
          missing: z.int().min(0),
        }),
      ),
    }),
    [],
  ),

  /** What was on the bills that count, after discount and before tax. */
  sumBillItems: read(['staff', 'event'], daySpan, z.strictObject({ items: z.array(soldItem) }), []),

  sumBillHours: read(
    ['staff', 'event'],
    daySpan,
    z.strictObject({ hours: z.array(hourCount) }),
    [],
  ),

  /** How often each was done, and for how much. A kind that did not happen is left out. */
  sumBillChanges: read(
    ['staff', 'event'],
    daySpan,
    z.strictObject({
      rows: z.array(z.strictObject({ kind: billChange, count: z.int().min(1), amountPaise })),
    }),
    [],
  ),
  listBillChanges: read(
    ['staff', 'event'],
    z.strictObject({
      span: daySpan,
      kind: billChange,
      after: changesAfter,
      limit: changesLimit,
    }),
    changeList,
    [],
  ),

  /**
   * Whether bills are made here now. `not_available` when Billing is off or not there, although it
   * still reads old bills. For a dock that asks for a bill, and otherwise lets staff type.
   */
  isMakingBills: readWhenOn(
    ['staff'],
    z.strictObject({}),
    z.strictObject({ making: z.literal(true) }),
    [],
  ),
};
export type BillingCalls = Callable<typeof billingCalls>;

/**
 * The record is always the bill. `changed`: it was voided, money was given back or its service charge
 * was taken off. A correction is `changed` for the old bill and `issued` for the new one. One that was
 * billed twice without internet is void from the start: it is `changed` and never `issued`.
 */
export const billingEvents = ['billing.bill.issued', 'billing.bill.changed'] as const;
