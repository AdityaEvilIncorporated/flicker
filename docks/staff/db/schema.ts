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
import type { TipWay } from '../rules';

// Names and types only. Keys, checks and row rules live in db/migrations.

const time = (name: string) => timestamp(name, { withTimezone: true });
const paise = (name: string) => bigint(name, { mode: 'number' });
const key = () => ({ tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() });
const createdAt = () =>
  time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`);

export const entries = pgTable('dk_staff_entries', {
  ...key(),
  staffId: uuid('staff_id').notNull(),
  outletId: uuid('outlet_id'),
  day: date('day').notNull(),
  inAt: time('in_at').notNull(),
  outAt: time('out_at'),
  removedAt: time('removed_at'),
  createdAt: createdAt(),
});

export type ChangeKind = 'in' | 'out' | 'added' | 'fixed' | 'removed' | 'file';
export type How = 'code' | 'printed' | 'counter';
export const changes = pgTable('dk_staff_changes', {
  ...key(),
  outletId: uuid('outlet_id'),
  entryId: uuid('entry_id').notNull(),
  kind: text('kind').$type<ChangeKind>().notNull(),
  inAt: time('in_at').notNull(),
  outAt: time('out_at'),
  how: text('how').$type<How>(),
  reason: text('reason'),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  madeOffline: boolean('made_offline').notNull(),
  at: time('at').notNull(),
  createdAt: createdAt(),
});

export const keys = pgTable('dk_staff_keys', {
  ...key(),
  codeSecret: text('code_secret').notNull(),
  createdAt: createdAt(),
});

export const points = pgTable('dk_staff_points', {
  ...key(),
  isOn: boolean('is_on').notNull(),
  changedAt: time('changed_at').notNull(),
});

export const shifts = pgTable('dk_staff_shifts', {
  ...key(),
  outletId: uuid('outlet_id'),
  staffId: uuid('staff_id').notNull(),
  day: date('day').notNull(),
  fromMinute: integer('from_minute'),
  toMinute: integer('to_minute'),
  publishedFrom: integer('published_from'),
  publishedTo: integer('published_to'),
  createdAt: createdAt(),
});

export const tips = pgTable('dk_staff_tips', {
  ...key(),
  outletId: uuid('outlet_id'),
  day: date('day').notNull(),
  upiPaise: paise('upi_paise').notNull(),
  cashPaise: paise('cash_paise').notNull(),
  way: text('way').$type<TipWay>().notNull(),
  byStaffId: uuid('by_staff_id'),
  at: time('at').notNull(),
  replacedAt: time('replaced_at'),
});

export const tipShares = pgTable('dk_staff_tip_shares', {
  ...key(),
  outletId: uuid('outlet_id'),
  tipId: uuid('tip_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  minutes: integer('minutes').notNull(),
  amountPaise: paise('amount_paise').notNull(),
});

export const fileNames = pgTable('dk_staff_file_names', {
  ...key(),
  fileName: text('file_name').notNull(),
  staffId: uuid('staff_id').notNull(),
});
