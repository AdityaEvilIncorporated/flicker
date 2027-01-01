import type { Channel, OrderLine, OrderPlace, OrderStage } from '@flicker/schemas';
import { sql } from 'drizzle-orm';
import type { PaidMethod } from '../offline-bodies';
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

// Names and types only. Keys, checks and row rules live in db/migrations.

export type OrderSource = 'staff' | 'diner' | 'event';

const time = (name: string) => timestamp(name, { withTimezone: true });
const paise = (name: string) => bigint(name, { mode: 'number' });

export const letters = pgTable('dk_orders_letters', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  deviceId: uuid('device_id'),
  /** Only without a device. Null: the first outlet. */
  outletId: uuid('outlet_id'),
  letter: text('letter').notNull(),
  chosenAt: time('chosen_at')
    .notNull()
    .default(sql`clock_timestamp()`),
});

export const orders = pgTable('dk_orders_orders', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  channel: text('channel').$type<Channel>().notNull(),
  phoned: boolean('phoned').notNull().default(false),
  customerId: uuid('customer_id'),
  pickupAt: time('pickup_at'),
  remindAt: time('remind_at'),
  placeKind: text('place_kind').$type<OrderPlace['kind']>(),
  placeId: uuid('place_id'),
  placeName: text('place_name'),
  sittingId: uuid('sitting_id'),
  note: text('note'),
  stage: text('stage').$type<OrderStage>().notNull(),
  payFirst: boolean('pay_first').notNull().default(false),
  numberDay: date('number_day'),
  numberLetter: text('number_letter'),
  number: integer('number'),
  numberDoubtful: boolean('number_doubtful').notNull().default(false),
  source: text('source').$type<OrderSource>().notNull(),
  madeOffline: boolean('made_offline').notNull().default(false),
  practice: boolean('practice').notNull().default(false),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  placedAt: time('placed_at').notNull(),
  begunAt: time('begun_at'),
  closedAt: time('closed_at'),
  statusCode: text('status_code'),
  guestName: text('guest_name'),
  confirmedAt: time('confirmed_at'),
  staysOpen: boolean('stays_open').notNull().default(false),
  replaces: uuid('replaces').array(),
  createdAt: time('created_at').notNull().defaultNow(),
  updatedAt: time('updated_at').notNull().defaultNow(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const lines = pgTable('dk_orders_lines', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  orderId: uuid('order_id').notNull(),
  position: integer('position').notNull(),
  addedWith: uuid('added_with').notNull(),
  itemId: uuid('item_id'),
  categoryId: uuid('category_id'),
  name: text('name').notNull(),
  variantName: text('variant_name'),
  choices: jsonb('choices').$type<OrderLine['choices']>().notNull().default([]),
  parts: jsonb('parts').$type<OrderLine['parts']>().notNull().default([]),
  unit: text('unit').$type<OrderLine['amount']['unit']>().notNull(),
  quantity: integer('quantity').notNull(),
  unitPaise: paise('unit_paise').notNull(),
  linePaise: paise('line_paise').notNull(),
  taxClass: text('tax_class'),
  note: text('note'),
  course: integer('course'),
  hold: boolean('hold').notNull().default(false),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  addedAt: time('added_at').notNull(),
  madeOffline: boolean('made_offline').notNull().default(false),
  createdAt: time('created_at').notNull().defaultNow(),
});

export const cancelledLines = pgTable('dk_orders_cancelled_lines', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  orderId: uuid('order_id').notNull(),
  lineId: uuid('line_id').notNull(),
  reason: text('reason').notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  approvedBy: uuid('approved_by'),
  cancelledAt: time('cancelled_at').notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
});

export const stages = pgTable('dk_orders_stages', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  orderId: uuid('order_id').notNull(),
  stage: text('stage').$type<OrderStage>().notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  reachedAt: time('reached_at').notNull(),
  createdAt: time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`),
});

export const paidMarks = pgTable('dk_orders_paid_marks', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  orderId: uuid('order_id').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  /** Null: nobody said. */
  method: text('method').$type<PaidMethod>(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  markedAt: time('marked_at').notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
});

/** A mark that is named here does not count any more. */
export const undoneMarks = pgTable('dk_orders_undone_marks', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  orderId: uuid('order_id').notNull(),
  markId: uuid('mark_id').notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  undoneAt: time('undone_at').notNull(),
  createdAt: time('created_at').notNull().defaultNow(),
});

export const endedSittings = pgTable('dk_orders_ended_sittings', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  endedAt: time('ended_at').notNull().defaultNow(),
});

export const watchers = pgTable('dk_orders_watchers', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  visitId: uuid('visit_id').notNull(),
  orderId: uuid('order_id'),
  createdAt: time('created_at').notNull().defaultNow(),
});
