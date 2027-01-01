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
import type { Unit } from '../rules';

// Names and types only. Keys, checks and row rules live in db/migrations.

const time = (name: string) => timestamp(name, { withTimezone: true });
const whole = (name: string) => bigint(name, { mode: 'number' });
const key = () => ({ tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() });
const createdAt = () =>
  time('created_at')
    .notNull()
    .default(sql`clock_timestamp()`);

export const items = pgTable('dk_stock_items', {
  ...key(),
  name: text('name').notNull(),
  unit: text('unit').$type<Unit>().notNull(),
  low: whole('low'),
  amount: whole('amount').notNull().default(0),
  archivedAt: time('archived_at'),
  createdAt: createdAt(),
});

export const purchases = pgTable('dk_stock_purchases', {
  ...key(),
  supplier: text('supplier').notNull(),
  billNumber: text('bill_number'),
  day: date('day').notNull(),
  totalPaise: whole('total_paise').notNull(),
  byStaffId: uuid('by_staff_id'),
  at: time('at').notNull(),
  createdAt: createdAt(),
  takenBackAt: time('taken_back_at'),
  takenBackBy: uuid('taken_back_by'),
  takenBackReason: text('taken_back_reason'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const purchaseLines = pgTable('dk_stock_purchase_lines', {
  ...key(),
  purchaseId: uuid('purchase_id').notNull(),
  position: integer('position').notNull(),
  itemId: uuid('item_id').notNull(),
  amount: whole('amount').notNull(),
  pricePaise: whole('price_paise').notNull(),
});

export type MoveKind = 'bought' | 'taken_back' | 'counted' | 'wasted' | 'used' | 'put_back';
export const moves = pgTable('dk_stock_moves', {
  ...key(),
  itemId: uuid('item_id').notNull(),
  changeId: uuid('change_id').notNull(),
  kind: text('kind').$type<MoveKind>().notNull(),
  amount: whole('amount').notNull(),
  inCount: boolean('in_count').notNull(),
  counted: whole('counted'),
  reason: text('reason'),
  purchaseId: uuid('purchase_id'),
  orderLineId: uuid('order_line_id'),
  byStaffId: uuid('by_staff_id'),
  deviceId: uuid('device_id'),
  madeOffline: boolean('made_offline').notNull(),
  at: time('at').notNull(),
  createdAt: createdAt(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const recipes = pgTable('dk_stock_recipes', {
  ...key(),
  menuItemId: uuid('menu_item_id').notNull(),
  variantName: text('variant_name'),
  updatedAt: time('updated_at').notNull(),
});

export const recipeParts = pgTable('dk_stock_recipe_parts', {
  ...key(),
  recipeId: uuid('recipe_id').notNull(),
  position: integer('position').notNull(),
  itemId: uuid('item_id').notNull(),
  amount: whole('amount').notNull(),
});

export const orderLines = pgTable('dk_stock_order_lines', {
  ...key(),
  orderId: uuid('order_id').notNull(),
  seenAt: time('seen_at').notNull(),
  putBackAt: time('put_back_at'),
});

/** What the other outlets have. That of the first is on the item. */
export const amounts = pgTable('dk_stock_amounts', {
  ...key(),
  id: uuid('id').notNull().defaultRandom(),
  itemId: uuid('item_id').notNull(),
  outletId: uuid('outlet_id').notNull(),
  amount: whole('amount').notNull(),
});
