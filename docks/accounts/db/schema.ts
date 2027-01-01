import { sql } from 'drizzle-orm';
import { bigint, customType, date, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { EntryKind, ExpenseKind, PaidBy } from '../figures';

// Names and types only. Keys, checks and row rules live in db/migrations.

const time = (name: string) => timestamp(name, { withTimezone: true });
const paise = (name: string) => bigint(name, { mode: 'number' });
const key = () => ({ tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() });
const createdAt = () =>
  time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`);
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const photos = pgTable('dk_accounts_photos', {
  ...key(),
  outletId: uuid('outlet_id'),
  jpeg: bytea('jpeg').notNull(),
  createdAt: createdAt(),
});

export const expenses = pgTable('dk_accounts_expenses', {
  ...key(),
  outletId: uuid('outlet_id'),
  day: date('day').notNull(),
  kind: text('kind').$type<ExpenseKind>().notNull(),
  amountPaise: paise('amount_paise').notNull(),
  paidBy: text('paid_by').$type<PaidBy>().notNull(),
  note: text('note'),
  photoId: uuid('photo_id'),
  byStaffId: uuid('by_staff_id'),
  createdAt: createdAt(),
  takenBackAt: time('taken_back_at'),
  takenBackBy: uuid('taken_back_by'),
  takenBackReason: text('taken_back_reason'),
});

export const customers = pgTable('dk_accounts_customers', {
  ...key(),
  limitPaise: paise('limit_paise').notNull(),
  createdAt: createdAt(),
});

export const entries = pgTable('dk_accounts_entries', {
  ...key(),
  customerId: uuid('customer_id').notNull(),
  kind: text('kind').$type<EntryKind>().notNull(),
  amountPaise: paise('amount_paise').notNull(),
  billId: uuid('bill_id'),
  billNumber: text('bill_number'),
  paidBy: text('paid_by').$type<PaidBy>(),
  entryId: uuid('entry_id'),
  note: text('note'),
  byStaffId: uuid('by_staff_id'),
  approvedBy: uuid('approved_by'),
  at: time('at').notNull(),
  day: date('day').notNull(),
  createdAt: createdAt(),
});
