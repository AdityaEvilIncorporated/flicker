import { pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

export type HelloNoteStatus = 'open' | 'closed';

// Names and types only. Keys, checks and row rules live in db/migrations.
export const dkHelloNotes = pgTable('dk_hello_notes', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  title: text('title').notNull(),
  status: text('status').$type<HelloNoteStatus>().notNull().default('open'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
