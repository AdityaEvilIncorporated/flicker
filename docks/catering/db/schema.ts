import { bigint, date, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { QuoteLine } from '../rules';

// Names and types only. Keys, checks and row rules live in db/migrations.

export const WAYS = ['cash', 'upi', 'card', 'bank'] as const;
export type Way = (typeof WAYS)[number];
export const UNDO_REASONS = [
  'wrong_amount',
  'wrong_event',
  'not_received',
  'entered_twice',
] as const;
export type UndoReason = (typeof UNDO_REASONS)[number];

const at = (column: string) => timestamp(column, { withTimezone: true });
const paise = (column: string) => bigint(column, { mode: 'number' }).notNull();
const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const createdAt = at('created_at').notNull().defaultNow();

export const events = pgTable('dk_catering_events', {
  ...ids,
  customerId: uuid('customer_id').notNull(),
  code: text('code').notNull(),
  words: text('words'),
  cancelledAt: at('cancelled_at'),
  cancelledBy: uuid('cancelled_by'),
  staffId: uuid('staff_id'),
  createdAt,
  outletId: uuid('outlet_id'),
});

export const versions = pgTable('dk_catering_versions', {
  ...ids,
  eventId: uuid('event_id').notNull(),
  customerId: uuid('customer_id').notNull(),
  number: integer('number').notNull(),
  revision: integer('revision').notNull().default(1),
  about: text('about'),
  eventDay: date('event_day').notNull(),
  eventMinute: integer('event_minute').notNull(),
  guests: integer('guests').notNull(),
  lines: jsonb('lines').$type<QuoteLine[]>().notNull(),
  terms: text('terms'),
  validUntil: date('valid_until').notNull(),
  taxClass: text('tax_class').notNull(),
  subtotalPaise: paise('subtotal_paise'),
  taxablePaise: paise('taxable_paise'),
  cgstPaise: paise('cgst_paise'),
  sgstPaise: paise('sgst_paise'),
  roundOffPaise: paise('round_off_paise'),
  totalPaise: paise('total_paise'),
  staffId: uuid('staff_id'),
  sentAt: at('sent_at'),
  sentBy: uuid('sent_by'),
  createdAt,
  outletId: uuid('outlet_id'),
});

export const answers = pgTable('dk_catering_answers', {
  ...ids,
  eventId: uuid('event_id').notNull(),
  customerId: uuid('customer_id').notNull(),
  versionId: uuid('version_id').notNull(),
  kind: text('kind').$type<'agreed' | 'change'>().notNull(),
  said: text('said'),
  answeredAt: at('answered_at').notNull(),
  createdAt,
  outletId: uuid('outlet_id'),
});

export const payments = pgTable('dk_catering_payments', {
  ...ids,
  eventId: uuid('event_id').notNull(),
  kind: text('kind').$type<'payment' | 'refund' | 'undo'>().notNull(),
  amountPaise: paise('amount_paise'),
  way: text('way').$type<Way>().notNull(),
  day: date('day').notNull(),
  undoesId: uuid('undoes_id'),
  reason: text('reason').$type<UndoReason>(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  createdAt,
  outletId: uuid('outlet_id'),
});
