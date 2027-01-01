import type { TaxRegime } from '@flicker/money';
import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { ServiceCode, Split } from '../offline-bodies';

// Names and types only. Keys, checks and row rules live in db/migrations.

const time = (name: string) => timestamp(name, { withTimezone: true });
const paise = (name: string) => bigint(name, { mode: 'number' });
const key = () => ({ tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() });
const now = () => time('created_at').notNull().defaultNow();
const clock = () =>
  time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`);

export const businesses = pgTable('dk_billing_businesses', {
  ...key(),
  name: text('name').notNull(),
  legalName: text('legal_name').notNull(),
  address: text('address').notNull(),
  gstin: text('gstin'),
  fssai: text('fssai'),
  fromDevice: boolean('from_device').notNull().default(false),
  createdAt: clock(),
});

export const taxRules = pgTable('dk_billing_tax_rules', {
  ...key(),
  regime: text('regime').$type<TaxRegime>().notNull(),
  typedTaxClass: text('typed_tax_class').notNull(),
  roundToRupee: boolean('round_to_rupee').notNull(),
  discountLimitPercent: integer('discount_limit_percent').notNull(),
  serviceChargePercent: integer('service_charge_percent'),
  serviceChargeTaxClass: text('service_charge_tax_class'),
  serviceCode: text('service_code').$type<ServiceCode>().notNull().default('9963'),
  fromDevice: boolean('from_device').notNull().default(false),
  staffId: uuid('staff_id'),
  createdAt: clock(),
});

export const series = pgTable('dk_billing_series', {
  ...key(),
  deviceId: uuid('device_id').notNull(),
  series: text('series').notNull(),
  createdAt: clock(),
});

export const bills = pgTable('dk_billing_bills', {
  ...key(),
  series: text('series').notNull(),
  financialYear: text('financial_year').notNull(),
  sequence: integer('sequence').notNull(),
  number: text('number').notNull(),
  businessId: uuid('business_id').notNull(),
  rulesId: uuid('rules_id').notNull(),
  regime: text('regime').$type<TaxRegime>().notNull(),
  day: date('day').notNull(),
  label: text('label'),
  lineCount: integer('line_count').notNull(),
  subtotalPaise: paise('subtotal_paise').notNull(),
  discountKind: text('discount_kind').$type<'percent' | 'amount'>(),
  discountValue: paise('discount_value'),
  discountPaise: paise('discount_paise').notNull(),
  discountReason: text('discount_reason'),
  discountApprovedBy: uuid('discount_approved_by'),
  serviceChargePercent: integer('service_charge_percent'),
  serviceChargePaise: paise('service_charge_paise'),
  serviceChargeTaxClass: text('service_charge_tax_class'),
  serviceChargeCgstPaise: paise('service_charge_cgst_paise'),
  serviceChargeSgstPaise: paise('service_charge_sgst_paise'),
  serviceChargeBy: uuid('service_charge_by'),
  serviceChargeAgreedAt: time('service_charge_agreed_at'),
  taxablePaise: paise('taxable_paise').notNull(),
  cgstPaise: paise('cgst_paise').notNull(),
  sgstPaise: paise('sgst_paise').notNull(),
  vatPaise: paise('vat_paise').notNull(),
  roundToRupee: boolean('round_to_rupee').notNull(),
  roundOffPaise: integer('round_off_paise').notNull(),
  totalPaise: paise('total_paise').notNull(),
  correctsBillId: uuid('corrects_bill_id'),
  buyerName: text('buyer_name'),
  buyerAddress: text('buyer_address'),
  buyerGstin: text('buyer_gstin'),
  staffId: uuid('staff_id').notNull(),
  deviceId: uuid('device_id').notNull(),
  madeOffline: boolean('made_offline').notNull().default(false),
  issuedAt: time('issued_at').notNull(),
  createdAt: now(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const lines = pgTable('dk_billing_lines', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  billId: uuid('bill_id').notNull(),
  position: integer('position').notNull(),
  lineCount: integer('line_count').notNull(),
  orderId: uuid('order_id'),
  orderLineId: uuid('order_line_id'),
  turn: integer('turn'),
  name: text('name').notNull(),
  variantName: text('variant_name'),
  choices: jsonb('choices').$type<{ name: string; count: number }[]>().notNull().default([]),
  unit: text('unit').$type<'piece' | 'gram'>().notNull(),
  quantity: integer('quantity').notNull(),
  unitPaise: paise('unit_paise').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  taxClass: text('tax_class').notNull(),
  discountPaise: paise('discount_paise').notNull(),
  taxablePaise: paise('taxable_paise').notNull(),
  cgstPaise: paise('cgst_paise').notNull(),
  sgstPaise: paise('sgst_paise').notNull(),
  vatPaise: paise('vat_paise').notNull(),
  createdAt: now(),
});

export const voids = pgTable('dk_billing_voids', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  kind: text('kind').$type<'void' | 'correction' | 'duplicate'>().notNull(),
  otherBillId: uuid('other_bill_id'),
  reason: text('reason').notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  approvedBy: uuid('approved_by'),
  voidedAt: time('voided_at').notNull(),
  createdAt: now(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const refunds = pgTable('dk_billing_refunds', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  reason: text('reason').notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  approvedBy: uuid('approved_by'),
  refundedAt: time('refunded_at').notNull(),
  createdAt: now(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const chargeRemovals = pgTable('dk_billing_charge_removals', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  taxablePaise: paise('taxable_paise').notNull(),
  cgstPaise: paise('cgst_paise').notNull(),
  sgstPaise: paise('sgst_paise').notNull(),
  roundOffPaise: integer('round_off_paise').notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  removedAt: time('removed_at').notNull(),
  createdAt: now(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const creditSeries = pgTable('dk_billing_credit_series', {
  ...key(),
  deviceId: uuid('device_id'),
  /** Only on one without a device. Empty means the first outlet. */
  outletId: uuid('outlet_id'),
  series: text('series').notNull(),
  madeIn: text('made_in')
    .notNull()
    .default(sql`app.this_database()`),
  createdAt: clock(),
});

export const creditNotes = pgTable('dk_billing_credit_notes', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  refundId: uuid('refund_id'),
  removalId: uuid('removal_id'),
  series: text('series').notNull(),
  financialYear: text('financial_year').notNull(),
  sequence: integer('sequence').notNull(),
  number: text('number').notNull(),
  day: date('day').notNull(),
  taxablePaise: paise('taxable_paise').notNull(),
  cgstPaise: paise('cgst_paise').notNull(),
  sgstPaise: paise('sgst_paise').notNull(),
  vatPaise: paise('vat_paise').notNull(),
  roundOffPaise: integer('round_off_paise').notNull(),
  totalPaise: paise('total_paise').notNull(),
  issuedAt: time('issued_at').notNull(),
  createdAt: now(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const creditLines = pgTable('dk_billing_credit_lines', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  noteId: uuid('note_id').notNull(),
  position: integer('position').notNull(),
  taxablePaise: paise('taxable_paise').notNull(),
  cgstPaise: paise('cgst_paise').notNull(),
  sgstPaise: paise('sgst_paise').notNull(),
  vatPaise: paise('vat_paise').notNull(),
  createdAt: now(),
});

export interface SplitPart {
  readonly amountPaise: number;
  /** Only when it was split by item. */
  readonly lines?: readonly { readonly position: number; readonly share: number }[];
}

export const splits = pgTable('dk_billing_splits', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  kind: text('kind').$type<Split['kind']>().notNull(),
  payablePaise: paise('payable_paise').notNull(),
  parts: jsonb('parts').$type<SplitPart[]>().notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  splitAt: time('split_at').notNull(),
  createdAt: clock(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});
