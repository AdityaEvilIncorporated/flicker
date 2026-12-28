import type { TenantStatus } from '@flicker/schemas';
import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Names and types only. Keys, checks and row rules live in migrations/control.

export const tenants = pgTable('tenants', {
  id: uuid('id').notNull(),
  name: text('name').notNull(),
  status: text('status').$type<TenantStatus>().notNull().default('pending'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const tenantMembers = pgTable('tenant_members', {
  tenantId: uuid('tenant_id').notNull(),
  userId: uuid('user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
