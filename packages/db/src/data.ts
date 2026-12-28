import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Names and types only. Keys, checks and row rules live in migrations/data.

export const outlets = pgTable('outlets', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
