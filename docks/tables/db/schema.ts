import { sql } from 'drizzle-orm';
import type { issueKind } from '@flicker/schemas';
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { z } from 'zod';

// Names and types only. Keys, checks and row rules live in db/migrations.

export type Shape = 'square' | 'round' | 'long';
export type Bill = 'none' | 'due' | 'paid';
export type UnpaidReason = 'left_without_paying' | 'complimentary' | 'mistake' | 'other';

const at = (column: string) => timestamp(column, { withTimezone: true });
const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const history = {
  version: integer('version').notNull().default(1),
  archivedAt: at('archived_at'),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
};

export const sections = pgTable('dk_tables_sections', {
  ...ids,
  name: text('name').notNull(),
  position: integer('position').notNull().default(0),
  ...history,
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const tables = pgTable('dk_tables_tables', {
  ...ids,
  sectionId: uuid('section_id'),
  name: text('name').notNull(),
  seats: integer('seats').notNull(),
  shape: text('shape').$type<Shape>().notNull().default('square'),
  position: integer('position').notNull().default(0),
  planX: integer('plan_x'),
  planY: integer('plan_y'),
  /** To try things out. Never with real guests: the keys see to it. */
  practice: boolean('practice').notNull().default(false),
  ...history,
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const sittings = pgTable('dk_tables_sittings', {
  ...ids,
  guests: integer('guests'),
  handlerStaffId: uuid('handler_staff_id'),
  bill: text('bill').$type<Bill>().notNull().default('none'),
  billKept: boolean('bill_kept').notNull().default(false),
  startedAt: at('started_at').notNull().defaultNow(),
  endedAt: at('ended_at'),
  endedBy: uuid('ended_by'),
  mergedInto: uuid('merged_into'),
  practice: boolean('practice').notNull().default(false),
  unpaidReason: text('unpaid_reason').$type<UnpaidReason>(),
  unpaidNote: text('unpaid_note'),
  unpaidPaise: bigint('unpaid_paise', { mode: 'number' }),
  approvedBy: uuid('approved_by'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const places = pgTable('dk_tables_places', {
  tenantId: ids.tenantId,
  id: uuid('id').notNull().defaultRandom(),
  sittingId: uuid('sitting_id').notNull(),
  tableId: uuid('table_id').notNull(),
  position: integer('position').notNull(),
  since: at('since').notNull().defaultNow(),
  leftAt: at('left_at'),
  freedAt: at('freed_at'),
  practice: boolean('practice').notNull().default(false),
});

export const movedVisits = pgTable('dk_tables_moved_visits', {
  ...ids,
  sittingId: uuid('sitting_id').notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
});

export const orders = pgTable('dk_tables_orders', {
  ...ids,
  sittingId: uuid('sitting_id').notNull(),
  paidAt: at('paid_at'),
  createdAt: at('created_at').notNull().defaultNow(),
});

export const issues = pgTable('dk_tables_issues', {
  ...ids,
  sittingId: uuid('sitting_id').notNull(),
  kind: text('kind').$type<z.infer<typeof issueKind>>().notNull(),
  orderId: uuid('order_id'),
  lineId: uuid('line_id'),
  note: text('note'),
  reportedBy: uuid('reported_by'),
  reportedAt: at('reported_at').notNull().defaultNow(),
  closedBy: uuid('closed_by'),
  closedAt: at('closed_at'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const changes = pgTable('dk_tables_changes', {
  ...ids,
  requestHash: text('request_hash').notNull(),
  answer: jsonb('answer').$type<object>(),
  createdAt: at('created_at').notNull().defaultNow(),
});

export type Outcome = 'seated' | 'left' | 'no_show' | 'cancelled';

export const guests = pgTable('dk_tables_guests', {
  ...ids,
  customerId: uuid('customer_id').notNull(),
  guests: integer('guests').notNull(),
  note: text('note'),
  bookedFor: at('booked_for'),
  arrivedAt: at('arrived_at'),
  tableIds: uuid('table_ids').array().notNull().default([]),
  outcome: text('outcome').$type<Outcome>(),
  sittingId: uuid('sitting_id'),
  endedAt: at('ended_at'),
  endedBy: uuid('ended_by'),
  createdAt: at('created_at').notNull().defaultNow(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});
