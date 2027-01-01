import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type { BilledLine, TaxRow } from '../calc';
import type { DrinkKind, Hours, Method } from '../rules';

// Names and types only. Keys, checks and row rules live in db/migrations.

const time = (name: string) => timestamp(name, { withTimezone: true });
const whole = (name: string) => bigint(name, { mode: 'number' });
const key = () => ({ tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() });
const createdAt = () =>
  time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`);

export const rules = pgTable('dk_bar_rules', {
  ...key(),
  outletId: uuid('outlet_id'),
  legalAge: integer('legal_age').notNull(),
  hours: jsonb('hours').$type<Hours>().notNull(),
  taxInside: boolean('tax_inside').notNull(),
  licence: text('licence'),
  byStaffId: uuid('by_staff_id'),
  at: time('at').notNull(),
  createdAt: createdAt(),
});

export const dryDays = pgTable('dk_bar_dry_days', {
  ...key(),
  outletId: uuid('outlet_id'),
  day: date('day').notNull(),
  name: text('name').notNull(),
  createdAt: createdAt(),
  removedAt: time('removed_at'),
});

export const drinks = pgTable('dk_bar_drinks', {
  ...key(),
  outletId: uuid('outlet_id'),
  name: text('name').notNull(),
  kind: text('kind').$type<DrinkKind>().notNull(),
  taxBp: integer('tax_bp').notNull(),
  bottleMl: integer('bottle_ml'),
  ml: whole('ml').notNull().default(0),
  closedBottles: whole('closed_bottles').notNull().default(0),
  archivedAt: time('archived_at'),
  createdAt: createdAt(),
});

export const sizes = pgTable('dk_bar_sizes', {
  ...key(),
  outletId: uuid('outlet_id'),
  drinkId: uuid('drink_id').notNull(),
  position: integer('position').notNull(),
  name: text('name').notNull(),
  ml: integer('ml'),
  pricePaise: whole('price_paise').notNull(),
  archivedAt: time('archived_at'),
  createdAt: createdAt(),
});

export const tabs = pgTable('dk_bar_tabs', {
  ...key(),
  outletId: uuid('outlet_id'),
  label: text('label'),
  tableName: text('table_name'),
  ageCheckedAt: time('age_checked_at').notNull(),
  ageCheckedBy: uuid('age_checked_by'),
  legalAge: integer('legal_age').notNull(),
  openedBy: uuid('opened_by'),
  openedAt: time('opened_at').notNull(),
  closedAt: time('closed_at'),
  createdAt: createdAt(),
});

export const lines = pgTable('dk_bar_lines', {
  ...key(),
  outletId: uuid('outlet_id'),
  tabId: uuid('tab_id').notNull(),
  roundId: uuid('round_id').notNull(),
  position: integer('position').notNull(),
  drinkId: uuid('drink_id').notNull(),
  sizeId: uuid('size_id').notNull(),
  name: text('name').notNull(),
  sizeName: text('size_name').notNull(),
  ml: integer('ml'),
  count: integer('count').notNull(),
  unitPaise: whole('unit_paise').notNull(),
  taxClass: text('tax_class').notNull(),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  madeOffline: boolean('made_offline').notNull(),
  at: time('at').notNull(),
  createdAt: createdAt(),
  removedAt: time('removed_at'),
  removedBy: uuid('removed_by'),
  removedReason: text('removed_reason'),
  removedApprovedBy: uuid('removed_approved_by'),
});

export interface Seller {
  readonly name: string;
  readonly legalName: string;
  readonly address: string;
  readonly licence: string | null;
}
export const bills = pgTable('dk_bar_bills', {
  ...key(),
  outletId: uuid('outlet_id'),
  tabId: uuid('tab_id').notNull(),
  series: text('series').notNull(),
  financialYear: text('financial_year').notNull(),
  sequence: integer('sequence').notNull(),
  number: text('number').notNull(),
  madeIn: text('made_in')
    .notNull()
    .default(sql`app.this_database()`),
  seller: jsonb('seller').$type<Seller>().notNull(),
  lines: jsonb('lines').$type<readonly BilledLine[]>().notNull(),
  taxes: jsonb('taxes').$type<readonly TaxRow[]>().notNull(),
  subtotalPaise: whole('subtotal_paise').notNull(),
  taxablePaise: whole('taxable_paise').notNull(),
  taxPaise: whole('tax_paise').notNull(),
  roundOffPaise: whole('round_off_paise').notNull(),
  totalPaise: whole('total_paise').notNull(),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  issuedAt: time('issued_at').notNull(),
  createdAt: createdAt(),
  paidAt: time('paid_at'),
  voidedAt: time('voided_at'),
  voidedBy: uuid('voided_by'),
  voidReason: text('void_reason'),
  voidApprovedBy: uuid('void_approved_by'),
});

export const payments = pgTable('dk_bar_payments', {
  ...key(),
  outletId: uuid('outlet_id'),
  billId: uuid('bill_id').notNull(),
  changeId: uuid('change_id').notNull(),
  kind: text('kind').$type<'taken' | 'given_back'>().notNull(),
  method: text('method').$type<Method>().notNull(),
  amountPaise: whole('amount_paise').notNull(),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  at: time('at').notNull(),
  createdAt: createdAt(),
});

export type MoveKind = 'received' | 'sold' | 'put_back' | 'spilled' | 'counted';
export const moves = pgTable('dk_bar_moves', {
  ...key(),
  outletId: uuid('outlet_id'),
  drinkId: uuid('drink_id').notNull(),
  changeId: uuid('change_id').notNull(),
  kind: text('kind').$type<MoveKind>().notNull(),
  ml: whole('ml').notNull(),
  closedBottles: whole('closed_bottles').notNull(),
  opened: integer('opened').notNull().default(0),
  inCount: boolean('in_count').notNull(),
  countedMl: whole('counted_ml'),
  countedClosed: whole('counted_closed'),
  reason: text('reason'),
  lineId: uuid('line_id'),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  madeOffline: boolean('made_offline').notNull(),
  at: time('at').notNull(),
  createdAt: createdAt(),
});
