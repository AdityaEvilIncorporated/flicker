import { sql } from 'drizzle-orm';
import {
  boolean,
  customType,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { JobState } from '@flicker/schemas';
import type { AnySlip, Paper } from '../slips';

// Names and types only. Keys, checks and row rules live in db/migrations.

export type Wish = 'always' | 'ask' | 'never';
export type Purpose = 'bills' | 'kitchen' | 'both';
export type Reach = 'system' | 'usb' | 'bluetooth' | 'helper';
export type JobKind = AnySlip['kind'];
export type TryResult = 'printed' | 'failed' | 'given_back';

const at = (column: string) => timestamp(column, { withTimezone: true });
const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

export const printers = pgTable('dk_printing_printers', {
  ...ids,
  outletId: uuid('outlet_id').notNull(),
  name: text('name').notNull(),
  paperMm: integer('paper_mm').$type<Paper>().notNull(),
  reach: text('reach').$type<Reach>().notNull(),
  purpose: text('purpose').$type<Purpose>().notNull(),
  createdAt: at('created_at').notNull().defaultNow(),
  updatedAt: at('updated_at').notNull().defaultNow(),
  archivedAt: at('archived_at'),
});

export const settings = pgTable('dk_printing_settings', {
  ...ids,
  bills: text('bills').$type<Wish>().notNull(),
  kitchen: text('kitchen').$type<Wish>().notNull(),
  footer: text('footer'),
  logoId: uuid('logo_id'),
  pbm: bytea('pbm'),
  updatedAt: at('updated_at').notNull().defaultNow(),
});

export const jobs = pgTable('dk_printing_jobs', {
  ...ids,
  outletId: uuid('outlet_id').notNull(),
  kind: text('kind').$type<JobKind>().notNull(),
  thingId: uuid('thing_id').notNull(),
  partId: uuid('part_id'),
  copy: boolean('copy').notNull(),
  practice: boolean('practice').notNull(),
  forPrinterId: uuid('for_printer_id'),
  content: jsonb('content').$type<AnySlip>(),
  customerId: uuid('customer_id'),
  state: text('state').$type<JobState>().notNull(),
  tryId: uuid('try_id'),
  tries: integer('tries').notNull().default(0),
  error: text('error'),
  mayHavePrinted: boolean('may_have_printed').notNull().default(false),
  waitingSince: at('waiting_since').notNull(),
  notBefore: at('not_before'),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id'),
  printedOffline: boolean('printed_offline').notNull().default(false),
  createdAt: at('created_at').notNull().defaultNow(),
  finishedAt: at('finished_at'),
});

export const tries = pgTable('dk_printing_tries', {
  ...ids,
  jobId: uuid('job_id').notNull(),
  printerId: uuid('printer_id'),
  staffId: uuid('staff_id'),
  deviceId: uuid('device_id').notNull(),
  takenAt: at('taken_at').notNull(),
  until: at('until').notNull(),
  result: text('result').$type<TryResult>(),
  error: text('error'),
  endedAt: at('ended_at'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});
