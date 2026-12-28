import { sql } from 'drizzle-orm';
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

// Names and types only. Keys, checks and row rules live in migrations/data.

export type StaffRole = 'owner' | 'manager' | 'cashier' | 'waiter' | 'kitchen';

export const outlets = pgTable('outlets', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  name: text('name').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const devices = pgTable('devices', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  outletId: uuid('outlet_id').notNull(),
  name: text('name').notNull(),
  billSeries: text('bill_series').notNull(),
  idleLockMinutes: integer('idle_lock_minutes').notNull().default(5),
  tokenHash: text('token_hash').notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const staff = pgTable('staff', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  name: text('name').notNull(),
  role: text('role').$type<StaffRole>().notNull(),
  pinHash: text('pin_hash').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const staffSessions = pgTable('staff_sessions', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  deviceId: uuid('device_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const pinAttempts = pgTable('pin_attempts', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  deviceId: uuid('device_id').notNull(),
  staffId: uuid('staff_id').notNull(),
  failed: integer('failed').notNull().default(0),
  locks: integer('locks').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const staffApprovals = pgTable('staff_approvals', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  deviceId: uuid('device_id').notNull(),
  requestedBy: uuid('requested_by').notNull(),
  approvedBy: uuid('approved_by').notNull(),
  action: text('action').notNull(),
  recordId: uuid('record_id').notNull(),
  amountPaise: bigint('amount_paise', { mode: 'number' }),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export type ActivityDetails = Readonly<
  Record<string, string | number | boolean | null | readonly string[]>
>;

export const activityLog = pgTable('activity_log', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  at: timestamp('at', { withTimezone: true })
    .notNull()
    .default(sql`clock_timestamp()`),
  actorKind: text('actor_kind').$type<'staff' | 'owner' | 'platform'>().notNull(),
  staffId: uuid('staff_id'),
  userId: uuid('user_id'),
  deviceId: uuid('device_id'),
  approvedBy: uuid('approved_by'),
  action: text('action').notNull(),
  recordId: uuid('record_id'),
  amountPaise: bigint('amount_paise', { mode: 'number' }),
  details: jsonb('details').$type<ActivityDetails>().notNull().default({}),
});
