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
import type { Method } from '../offline-bodies';

// Names and types only. Keys, checks and row rules live in db/migrations.

const time = (name: string) => timestamp(name, { withTimezone: true });
const paise = (name: string) => bigint(name, { mode: 'number' });
const key = () => ({ tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() });
const createdAt = () =>
  time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`);

export const bills = pgTable('dk_payments_bills', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  number: text('number').notNull(),
  label: text('label'),
  day: date('day').notNull(),
  issuedAt: time('issued_at').notNull(),
  outletId: uuid('outlet_id'),
  isVoid: boolean('is_void').notNull(),
  owedPaise: paise('owed_paise').notNull(),
  paidPaise: paise('paid_paise').notNull(),
  settled: jsonb('settled').$type<Readonly<Record<string, number>>>().notNull().default({}),
  marks: jsonb('marks').$type<Readonly<Record<string, readonly string[]>>>().notNull().default({}),
  updatedAt: time('updated_at').notNull().defaultNow(),
});

export const payments = pgTable('dk_payments_payments', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  groupId: uuid('group_id').notNull(),
  method: text('method').$type<Method>().notNull(),
  amountPaise: paise('amount_paise').notNull(),
  tenderedPaise: paise('tendered_paise'),
  reference: text('reference'),
  shareIndex: integer('share_index'),
  staffId: uuid('staff_id').notNull(),
  deviceId: uuid('device_id').notNull(),
  outletId: uuid('outlet_id'),
  madeOffline: boolean('made_offline').notNull(),
  takenAt: time('taken_at').notNull(),
  day: date('day').notNull(),
  createdAt: createdAt(),
});

export const reversals = pgTable('dk_payments_reversals', {
  ...key(),
  paymentId: uuid('payment_id').notNull(),
  reason: text('reason').notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  approvedBy: uuid('approved_by'),
  reversedAt: time('reversed_at').notNull(),
  day: date('day').notNull(),
  createdAt: createdAt(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const returns = pgTable('dk_payments_returns', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  groupId: uuid('group_id').notNull(),
  method: text('method').$type<Method>().notNull(),
  amountPaise: paise('amount_paise').notNull(),
  staffId: uuid('staff_id').notNull(),
  deviceId: uuid('device_id').notNull(),
  outletId: uuid('outlet_id'),
  returnedAt: time('returned_at').notNull(),
  day: date('day').notNull(),
  createdAt: createdAt(),
});

export const accounts = pgTable('dk_payments_accounts', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  groupId: uuid('group_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  at: time('at').notNull(),
  createdAt: createdAt(),
});

export const otherCash = pgTable('dk_payments_other_cash', {
  ...key(),
  amountPaise: paise('amount_paise').notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  at: time('at').notNull(),
  createdAt: createdAt(),
  undoesId: uuid('undoes_id'),
  outletId: uuid('outlet_id'),
});

export const settings = pgTable('dk_payments_settings', {
  ...key(),
  upiId: text('upi_id'),
  staffId: uuid('staff_id'),
  createdAt: createdAt(),
});

export type Outcome = 'confirmed' | 'counted' | 'not_arrived' | 'stopped';

export const claims = pgTable('dk_payments_claims', {
  ...key(),
  billId: uuid('bill_id').notNull(),
  groupId: uuid('group_id').notNull(),
  visitId: uuid('visit_id').notNull(),
  placeName: text('place_name').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  shareIndex: integer('share_index'),
  startedAt: time('started_at').notNull(),
  /** When staff were asked to look: as soon as the guest goes to pay. */
  saidAt: time('said_at'),
  closedAt: time('closed_at'),
  outcome: text('outcome').$type<Outcome>(),
  paymentId: uuid('payment_id'),
  staffId: uuid('staff_id'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});
