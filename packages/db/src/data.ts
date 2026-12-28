import { sql } from 'drizzle-orm';
import { integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Names and types only. Keys, checks and row rules live in migrations/data.

export const outlets = pgTable('outlets', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const events = pgTable('events', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  type: text('type').notNull(),
  recordId: uuid('record_id').notNull(),
  changeId: uuid('change_id').notNull(),
  sentAt: timestamp('sent_at', { withTimezone: true })
    .notNull()
    .default(sql`clock_timestamp()`),
  sortedAt: timestamp('sorted_at', { withTimezone: true }),
});

export const eventDeliveries = pgTable('event_deliveries', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  eventId: uuid('event_id').notNull(),
  dockId: text('dock_id').notNull(),
  status: text('status').$type<'pending' | 'done' | 'skipped'>().notNull().default('pending'),
  failures: integer('failures').notNull().default(0),
  nextAt: timestamp('next_at', { withTimezone: true }).notNull().defaultNow(),
  finishedAt: timestamp('finished_at', { withTimezone: true }),
});
