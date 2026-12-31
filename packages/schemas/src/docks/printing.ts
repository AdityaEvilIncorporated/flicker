import { z } from 'zod';
import { change, finishing, readWhenOn, refusal, type Callable } from './call';
import { amount, amountPaise, id, moment, name, note, unitPrice } from './common';

/**
 * What another dock gives Printing (D07). Every amount and number is printed as it is here: Printing
 * works nothing out and changes nothing.
 */

const text = (max: number) => name.max(max);
const signedPaise = z.int().min(-1_000_000_000_000).max(1_000_000_000_000);

/**
 * Where it is for: a table by its name, or an order by its token. `label` is what people call it, whole,
 * such as `T4` or `Parcel A-12`.
 */
const place = z.strictObject({ kind: z.enum(['table', 'order', 'label']), name });

export const billSlip = z.strictObject({
  kind: z.literal('bill'),
  business: z.strictObject({
    name,
    address: z.string().trim().max(500),
    gstin: text(20).nullable(),
    fssai: text(20).nullable(),
  }),
  regime: z.enum(['regular', 'composition', 'unregistered']),
  /** The bill's own number, as it was given out. */
  number: text(30),
  issuedAt: moment,
  /** What GST calls this service, on a tax invoice. Left out by slips from before it was printed. */
  serviceCode: text(10).nullable().optional(),
  /** A guest who bills it to their business. */
  buyer: z
    .strictObject({ name, address: z.string().trim().max(500), gstin: text(20) })
    .nullable()
    .optional(),
  /** Null for what was typed without a table or an order. */
  place: place.nullable(),
  lines: z
    .array(
      z.strictObject({
        name,
        variantName: name.nullable(),
        amount,
        /** For one piece or one kilogram. */
        unitPaise: unitPrice,
        linePaise: amountPaise,
      }),
    )
    .min(1)
    // Several full orders on one bill.
    .max(1_000),
  subtotalPaise: amountPaise,
  discount: z.strictObject({ label: text(30), amountPaise }).nullable(),
  /** Only when the diner agreed. `takenOffPaise`, with its tax, once it was removed from the bill. */
  serviceCharge: z
    .strictObject({
      percent: z.int().min(1).max(100),
      amountPaise,
      takenOffPaise: amountPaise.nullable(),
    })
    .nullable(),
  /** GST by its whole rate in percent, and state VAT. */
  taxes: z
    .array(
      z.strictObject({
        rate: z.number().min(0).max(100),
        cgstPaise: amountPaise,
        sgstPaise: amountPaise,
      }),
    )
    .max(20),
  vat: z.array(z.strictObject({ rate: z.number().min(0).max(100), vatPaise: amountPaise })).max(20),
  /** How much of these taxes is inside the prices above already. It gets a line of its own (D03). */
  includedTaxPaise: amountPaise,
  roundOffPaise: signedPaise,
  totalPaise: amountPaise,
  /** How it was paid, in the words to print, such as `Cash` or `UPI`. */
  payments: z.array(z.strictObject({ method: text(20), amountPaise })).max(20),
  changePaise: amountPaise,
  /** It keeps its number and says VOID. */
  void: z.boolean(),
});
export type BillSlip = z.infer<typeof billSlip>;

/** For the cook. There is no field for a price, on purpose. */
export const kitchenSlip = z.strictObject({
  kind: z.literal('kitchen'),
  /** `held`: do not start these yet. `released`: start them now. */
  mark: z.enum(['new', 'added', 'cancelled', 'held', 'released']),
  /** The ticket's number of the day. */
  number: z.int().min(0).max(1_000_000),
  place,
  /** When the restaurant has more than one station. */
  station: name.nullable(),
  sentAt: moment,
  /** Who took the order. Null when a diner sent it, or when it is not known. */
  staffName: name.nullable(),
  lines: z
    .array(
      z.strictObject({
        name,
        variantName: name.nullable(),
        choices: z.array(z.strictObject({ name, count: z.int().min(1).max(20) })).max(50),
        amount,
        note,
        /** The course it waits for. It is listed apart, so that nobody starts it. */
        heldCourse: z.int().min(1).max(9).nullable(),
      }),
    )
    .min(1)
    .max(500),
  note,
  /** Why it was cancelled. */
  reason: name.nullable(),
});
export type KitchenSlip = z.infer<typeof kitchenSlip>;

export const slipContent = z.discriminatedUnion('kind', [billSlip, kitchenSlip]);
export type SlipContent = z.infer<typeof slipContent>;

/**
 * - `asking`: the restaurant wants to be asked first. Nothing prints until staff say yes
 * - `waiting`, `taken`: it will print, or a device is at it
 * - `failed`: staff can try again
 * - `skipped`: staff said no, or its customer was deleted
 */
export const jobState = z.enum(['asking', 'waiting', 'taken', 'printed', 'failed', 'skipped']);
export type JobState = z.infer<typeof jobState>;

export const printingCalls = {
  /**
   * Asks for a slip. It answers at once and never waits for a printer. Call it in the transaction
   * that saves the bill or the ticket, and go on whatever it answers: a sale never stops for a slip.
   *
   * There is one job for each thing. Asking again, also from another device with another `changeId`,
   * gives the job that is there, and it does not print again. For more paper send `copy`.
   */
  print: change(
    // For a diner only a kitchen slip, of what they ordered.
    ['staff', 'diner', 'event'],
    {
      /**
       * What is printed: the bill, or the kitchen's ticket. A device that prints without internet
       * names the same id, so it must be one the device knows.
       */
      thingId: id,
      /** When one thing gives several slips, such as one for each station. */
      partId: id.nullable(),
      /** Null: the outlet of the device that asks, or the restaurant's only one. */
      outletId: id.nullable(),
      /** Whose bill or order it is, if known. Deleting them empties what the job holds. */
      customerId: id.nullable(),
      /** A practice order (T-065). It says so at the top. */
      practice: z.boolean(),
      /** A person pressed Print, so it is not asked again, and `never` does not count. */
      asked: z.boolean(),
      /** One more, marked as a copy. Only for staff, and it is kept who asked. */
      copy: z.boolean(),
      /**
       * It was made without internet, so that device may have printed it and the server hears of it
       * in a moment. The job then waits a little for that.
       */
      madeOffline: z.boolean(),
      content: slipContent,
    },
    /**
     * `jobId` is null when the restaurant never prints these. `losesText`: thermal printers cannot
     * write all of it, such as a dish in Hindi. The slip says so. Tell a person too.
     */
    z.discriminatedUnion('state', [
      z.strictObject({ state: z.literal('not_wanted'), jobId: z.null(), losesText: z.boolean() }),
      z.strictObject({ state: jobState, jobId: id, losesText: z.boolean() }),
    ]),
    [
      /** No such outlet, or there are several and none was named. */
      refusal('outlet_needed'),
      /** They were deleted, or are not on the list. Ask again without what is about them. */
      refusal('customer_gone'),
    ],
  ),

  /**
   * What is on this slip is no longer right, such as a bill whose service charge was taken off. If it
   * has not come out yet it never will. `printed` when it has, or may have: then more paper is a copy.
   */
  withdraw: finishing(
    change(
      ['staff'],
      { kind: z.enum(['bill', 'kitchen']), thingId: id, partId: id.nullable() },
      z.strictObject({
        /** What the job was before. Null when there was none. */
        state: jobState.nullable(),
        printed: z.boolean(),
      }),
      [],
    ),
  ),

  /** Whether kitchen slips come out of anything: there is a printer for them, and they are wanted. */
  readKitchenPrinting: readWhenOn(
    ['staff', 'event'],
    z.strictObject({}),
    z.strictObject({ prints: z.boolean() }),
    [],
  ),
};
export type PrintingCalls = Callable<typeof printingCalls>;
