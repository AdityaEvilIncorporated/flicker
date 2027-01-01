import { sql } from 'drizzle-orm';
import { bigint, boolean, date, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { MoveKind } from '../offline-bodies';

// Names and types only. Keys, checks and row rules live in db/migrations.

const time = (name: string) => timestamp(name, { withTimezone: true });
const paise = (name: string) => bigint(name, { mode: 'number' });
const key = () => ({ tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() });
const createdAt = () =>
  time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`);

export const accounts = pgTable('dk_shifts_accounts', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  countingSince: time('counting_since').notNull(),
  readUntil: time('read_until').notNull(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
  barReadUntil: time('bar_read_until'),
});

export const shifts = pgTable('dk_shifts_shifts', {
  ...key(),
  deviceId: uuid('device_id').notNull(),
  deviceName: text('device_name').notNull(),
  outletId: uuid('outlet_id'),
  openedBy: uuid('opened_by').notNull(),
  openedAt: time('opened_at').notNull(),
  openingPaise: paise('opening_paise').notNull(),
  madeOffline: boolean('made_offline').notNull(),
  createdAt: createdAt(),
  closeId: uuid('close_id'),
  closedBy: uuid('closed_by'),
  closedAt: time('closed_at'),
  day: date('day'),
  countedPaise: paise('counted_paise'),
  cashPaise: paise('cash_paise'),
  salesPaise: paise('sales_paise'),
  handedPaise: paise('handed_paise'),
  paidPaise: paise('paid_paise'),
  addedPaise: paise('added_paise'),
  safePaise: paise('safe_paise'),
  expectedPaise: paise('expected_paise'),
  reason: text('reason'),
  reasonBy: uuid('reason_by'),
  reasonAt: time('reason_at'),
});

const undone = () => ({
  undoneAt: time('undone_at'),
  undoneBy: uuid('undone_by'),
  undoneApprovedBy: uuid('undone_approved_by'),
});

export const handovers = pgTable('dk_shifts_handovers', {
  ...key(),
  shiftId: uuid('shift_id').notNull(),
  fromStaffId: uuid('from_staff_id').notNull(),
  expectedPaise: paise('expected_paise').notNull(),
  countedPaise: paise('counted_paise').notNull(),
  reason: text('reason'),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  at: time('at').notNull(),
  createdAt: createdAt(),
  ...undone(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const moves = pgTable('dk_shifts_moves', {
  ...key(),
  shiftId: uuid('shift_id').notNull(),
  kind: text('kind').$type<MoveKind>().notNull(),
  amountPaise: paise('amount_paise').notNull(),
  reason: text('reason').notNull(),
  staffId: uuid('staff_id'),
  approvedBy: uuid('approved_by'),
  at: time('at').notNull(),
  day: date('day').notNull(),
  madeOffline: boolean('made_offline').notNull(),
  createdAt: createdAt(),
  ...undone(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const cash = pgTable('dk_shifts_cash', {
  ...key(),
  kind: text('kind').$type<'taken' | 'reversed' | 'returned'>().notNull(),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  amountPaise: paise('amount_paise').notNull(),
  at: time('at').notNull(),
  shiftId: uuid('shift_id'),
  handoverId: uuid('handover_id'),
  createdAt: createdAt(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const events = pgTable('dk_shifts_events', {
  ...key(),
  name: text('name').notNull(),
  fromAt: time('from_at').notNull(),
  toAt: time('to_at').notNull(),
  staffId: uuid('staff_id'),
  createdAt: createdAt(),
  removedAt: time('removed_at'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});
