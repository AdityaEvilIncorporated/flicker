import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  integer,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { Stage, Step } from '../rules';

// Names and types only. Keys, checks and row rules live in db/migrations.

const time = (name: string) => timestamp(name, { withTimezone: true });
const paise = (name: string) => bigint(name, { mode: 'number' });
const key = () => ({ tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() });
const createdAt = () =>
  time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`);

export const deliveries = pgTable('dk_delivery_deliveries', {
  ...key(),
  outletId: uuid('outlet_id'),
  orderId: uuid('order_id'),
  orderLabel: text('order_label'),
  app: text('app'),
  appNumber: text('app_number'),
  customerId: uuid('customer_id'),
  address: text('address'),
  totalPaise: paise('total_paise').notNull(),
  collectPaise: paise('collect_paise'),
  billPaise: paise('bill_paise'),
  billedLinesPaise: paise('billed_lines_paise'),
  orderPaid: boolean('order_paid').notNull().default(false),
  stage: text('stage').$type<Stage>().notNull().default('new'),
  riderStaffId: uuid('rider_staff_id'),
  day: date('day').notNull(),
  takenAt: time('taken_at').notNull(),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  madeOffline: boolean('made_offline').notNull().default(false),
  createdAt: createdAt(),
});

export const lines = pgTable('dk_delivery_lines', {
  ...key(),
  outletId: uuid('outlet_id'),
  deliveryId: uuid('delivery_id').notNull(),
  position: integer('position').notNull(),
  name: text('name').notNull(),
  details: text('details'),
  unit: text('unit').$type<'piece' | 'gram'>().notNull(),
  quantity: integer('quantity').notNull(),
  cancelledAt: time('cancelled_at'),
  packedAt: time('packed_at'),
  packedBy: uuid('packed_by'),
});

export const steps = pgTable('dk_delivery_steps', {
  ...key(),
  outletId: uuid('outlet_id'),
  deliveryId: uuid('delivery_id').notNull(),
  step: text('step').$type<Step>().notNull(),
  riderStaffId: uuid('rider_staff_id'),
  cashPaise: paise('cash_paise'),
  reason: text('reason'),
  undoes: uuid('undoes'),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  madeOffline: boolean('made_offline').notNull(),
  at: time('at').notNull(),
  createdAt: createdAt(),
});

export const handovers = pgTable('dk_delivery_handovers', {
  ...key(),
  outletId: uuid('outlet_id'),
  fromStaffId: uuid('from_staff_id').notNull(),
  expectedPaise: paise('expected_paise').notNull(),
  countedPaise: paise('counted_paise').notNull(),
  reason: text('reason'),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  at: time('at').notNull(),
  createdAt: createdAt(),
});

export const handed = pgTable('dk_delivery_handed', {
  ...key(),
  outletId: uuid('outlet_id'),
  handoverId: uuid('handover_id').notNull(),
});

export const payouts = pgTable('dk_delivery_payouts', {
  ...key(),
  outletId: uuid('outlet_id'),
  app: text('app').notNull(),
  fromDay: date('from_day').notNull(),
  toDay: date('to_day').notNull(),
  byStaffId: uuid('by_staff_id'),
  createdAt: createdAt(),
  removedAt: time('removed_at'),
  removedBy: uuid('removed_by'),
});

export const payoutLines = pgTable('dk_delivery_payout_lines', {
  ...key(),
  outletId: uuid('outlet_id'),
  payoutId: uuid('payout_id').notNull(),
  position: integer('position').notNull(),
  appNumber: text('app_number').notNull(),
  valuePaise: paise('value_paise').notNull(),
  paidPaise: paise('paid_paise'),
});
