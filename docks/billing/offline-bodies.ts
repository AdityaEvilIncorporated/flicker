import { canTaxServiceCharge, readTaxClass, TAX_REGIMES } from '@flicker/money';
import { chosenItem, displayName, recordId, taxClass } from '@flicker/schemas';
import { cleanNumber, isFssai, isGstin, looksLikeGstin } from '@flicker/station/legal/check';
import { z } from 'zod';
import { MAX_BILL_LINES, MAX_ORDERS } from './calc';

/**
 * What a device saves without internet and sends later. It runs on the server and in the browser, so
 * nothing here may import either.
 */

/** Lower case, as Postgres gives it back, so that one id is always one text. */
export const id = recordId.toLowerCase();
export const moment = z.iso.datetime();
export const amountPaise = z.int().min(0).max(1_000_000_000_000);
/** Why a discount, void or refund was given. */
export const reason = displayName;
export const label = displayName.nullable();
export { MAX_BILL_LINES, MAX_ORDERS };
export const MAX_PEOPLE = 100;

const knownTax = taxClass.refine((code) => readTaxClass(code) !== null, 'Not a tax this app knows');

export const seriesText = z.string().regex(/^[A-HJ-NP-Z]{1,3}([0-9A-HJKMNP-TV-Z]{3})?$/);
export const financialYearText = z.string().regex(/^\d{4}$/);
/** Given out by the device itself, also with internet. */
export const billNumber = z.strictObject({
  series: seriesText,
  financialYear: financialYearText,
  sequence: z.int().min(1).max(9_999_999),
});
export type BillNumber = z.output<typeof billNumber>;

/** What GST calls a restaurant's service, in four digits or, above Rs 5 crore a year, in six. */
export const SERVICE_CODES = ['9963', '996331'] as const;
export type ServiceCode = (typeof SERVICE_CODES)[number];

export const rulesShape = {
  regime: z.enum(TAX_REGIMES),
  typedTaxClass: knownTax,
  roundToRupee: z.boolean(),
  discountLimitPercent: z.int().min(0).max(100),
  serviceCharge: z
    .strictObject({
      percent: z.int().min(1).max(20),
      taxClass: knownTax.refine((code) => {
        const found = readTaxClass(code);
        return found !== null && canTaxServiceCharge(found);
      }, 'A service charge has GST on top, or none'),
    })
    .nullable(),
  /** Left out by devices from before there was a choice. */
  serviceCode: z.enum(SERVICE_CODES).default('9963'),
};
const taxRules = z.strictObject({ id, ...rulesShape });
export type TaxRules = z.output<typeof taxRules>;

/** What the bill says about the restaurant. */
const business = z.strictObject({
  id,
  name: z.string().trim().min(1).max(200),
  legalName: z.string().trim().min(1).max(200),
  address: z.string().trim().min(1).max(400),
  gstin: z.string().refine(looksLikeGstin).nullable(),
  fssai: z.string().refine(isFssai).nullable(),
});
export type Business = z.output<typeof business>;

/** A guest who bills it to their business. Without all three it is no proof for their tax. */
export const buyer = z
  .strictObject({
    name: z.string().trim().min(1).max(200),
    address: z.string().trim().min(1).max(400),
    gstin: z.string().max(40).transform(cleanNumber).refine(isGstin, 'Not a GSTIN'),
  })
  .nullable();
export type Buyer = NonNullable<z.output<typeof buyer>>;

export const discount = z
  .strictObject({
    type: z.enum(['percent', 'amount']),
    /** Whole percent, or paise. */
    value: z.int().min(1).max(1_000_000_000_000),
    reason,
  })
  .refine((d) => d.type === 'amount' || d.value <= 100, 'More than 100 percent')
  .nullable();
export type Discount = NonNullable<z.output<typeof discount>>;

/** When the diner said yes to a service charge. Null: there is none on the bill. */
export const serviceCharge = z.strictObject({ agreedAt: moment }).nullable();

/** Copies, so that the bill never changes with the menu or the order. */
export const billLine = z
  .strictObject({
    /** Both null for what staff typed on the bill. */
    orderId: id.nullable(),
    lineId: id.nullable(),
    name: displayName,
    variantName: displayName.nullable(),
    choices: z.array(z.strictObject({ name: displayName, count: z.int().min(1).max(20) })).max(50),
    amount: chosenItem.shape.amount,
    /** For one piece or one kilogram. */
    unitPaise: z.int().min(0).max(1_000_000_000),
    linePaise: amountPaise,
    taxClass: knownTax,
  })
  .refine((l) => (l.orderId === null) === (l.lineId === null))
  .refine(
    ({ amount, unitPaise, linePaise }) =>
      amount.unit === 'piece'
        ? linePaise === unitPaise * amount.count
        : Math.abs(linePaise * 1000 - unitPaise * amount.grams) <= 500,
    'The line price does not match its unit price and amount',
  );
export type BillLine = z.output<typeof billLine>;

/** The id is the record's own. It has everything that is on the paper the guest already holds. */
export const offlineBill = z
  .strictObject({
    number: billNumber,
    business,
    rules: taxRules,
    label,
    lines: z.array(billLine).min(1).max(MAX_BILL_LINES),
    discount: discount,
    serviceCharge,
    /** Left out by devices from before there was one. */
    buyer: buyer.default(null),
    totalPaise: amountPaise,
  })
  .refine(({ lines }) => {
    const ids = lines.flatMap((l) => l.lineId ?? []);
    return new Set(ids).size === ids.length;
  }, 'The same line is there twice')
  .refine(
    ({ lines }) => new Set(lines.flatMap((l) => l.orderId ?? [])).size <= MAX_ORDERS,
    'Too many orders',
  );
export type OfflineBill = z.output<typeof offlineBill>;

export const split = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('equal'), people: z.int().min(2).max(MAX_PEOPLE) }),
  z.strictObject({
    kind: z.literal('items'),
    /** Who had which lines. Every line has to be somebody's. No names: a bill is never deleted. */
    people: z
      .array(
        z.strictObject({
          lines: z
            .array(
              z.strictObject({
                position: z.int().min(1).max(MAX_BILL_LINES),
                share: z.int().min(1).max(1_000_000),
              }),
            )
            .max(MAX_BILL_LINES),
        }),
      )
      .min(2)
      .max(MAX_PEOPLE),
  }),
]);
export type Split = z.output<typeof split>;

export const offlineSplit = z.strictObject({ billId: id, split, payablePaise: amountPaise });
export const offlineChargeOff = z.strictObject({ billId: id });
