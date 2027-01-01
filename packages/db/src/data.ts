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
  closedAt: timestamp('closed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/** Left out of an insert, the database fills in the outlet of the transaction. Null: the first. */
const outletId = uuid('outlet_id').default(sql`app.outlet_id()`);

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
  outletId,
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

export const devices = pgTable('devices', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  outletId: uuid('outlet_id').notNull(),
  name: text('name').notNull(),
  billSeries: text('bill_series').notNull(),
  idleLockMinutes: integer('idle_lock_minutes').notNull().default(5),
  kitchenScreen: boolean('kitchen_screen').notNull().default(false),
  tokenHash: text('token_hash').notNull(),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const deviceCodes = pgTable('device_codes', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  tokenHash: text('token_hash').notNull(),
  createdBy: uuid('created_by').notNull(),
  name: text('name').notNull(),
  outletId: uuid('outlet_id').notNull(),
  kitchenScreen: boolean('kitchen_screen').notNull().default(false),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  deviceId: uuid('device_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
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
  /** Works only there. Null: at every outlet. */
  outletId: uuid('outlet_id'),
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

export const syncRecords = pgTable('sync_records', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  kind: text('kind').notNull(),
  deviceId: uuid('device_id').notNull(),
  staffId: uuid('staff_id'),
  madeAt: timestamp('made_at', { withTimezone: true }).notNull(),
  receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
  status: text('status').$type<'saved' | 'review' | 'held' | 'dismissed'>().notNull(),
  reason: text('reason'),
  fingerprint: text('fingerprint').notNull(),
  body: text('body'),
  decidedBy: uuid('decided_by'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  outletId,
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
  outletId,
});

export const customers = pgTable('customers', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  name: text('name'),
  phone: text('phone'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
});

export const customerRepeats = pgTable('customer_repeats', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  customerId: uuid('customer_id').notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});

export const customerConsents = pgTable('customer_consents', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  customerId: uuid('customer_id').notNull(),
  agreed: boolean('agreed').notNull(),
  outletId: uuid('outlet_id'),
  at: timestamp('at', { withTimezone: true })
    .notNull()
    .default(sql`clock_timestamp()`),
});

export const dockSettings = pgTable('dock_settings', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  dockId: text('dock_id').notNull(),
  chosen: jsonb('chosen').$type<Readonly<Record<string, unknown>>>().notNull().default({}),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const publicCodes = pgTable('public_codes', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  placeId: uuid('place_id').notNull(),
  code: text('code').notNull(),
  retiredAt: timestamp('retired_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  outletId,
});

export const dinerVisits = pgTable('diner_visits', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  codeId: uuid('code_id').notNull(),
  placeId: uuid('place_id').notNull(),
  tokenHash: text('token_hash').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
});

export const dockChanges = pgTable('dock_changes', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull().defaultRandom(),
  dockId: text('dock_id').notNull(),
  changeId: uuid('change_id').notNull(),
  request: text('request').notNull(),
  answer: jsonb('answer').$type<Readonly<Record<string, unknown>>>(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
