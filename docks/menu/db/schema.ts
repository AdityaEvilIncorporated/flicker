import type { Channel } from '@flicker/schemas';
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

// Names and types only. Keys, checks and row rules live in db/migrations.

const bytes = customType<{ data: Buffer }>({ dataType: () => 'bytea' });

const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const linkIds = { ...ids, id: uuid('id').notNull().defaultRandom() };
const archivedAt = timestamp('archived_at', { withTimezone: true });
const createdAt = timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const history = {
  version: integer('version').notNull().default(1),
  archivedAt,
  createdAt,
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
};
const soldOut = {
  soldOut: boolean('sold_out').notNull().default(false),
  soldOutAt: timestamp('sold_out_at', { withTimezone: true }),
  soldOutBy: uuid('sold_out_by'),
};
const position = integer('position').notNull().default(0);

export const categories = pgTable('dk_menu_categories', {
  ...ids,
  name: text('name').notNull(),
  position,
  ...history,
});

export const taxes = pgTable('dk_menu_taxes', {
  ...ids,
  name: text('name').notNull(),
  taxClass: text('tax_class').notNull(),
  ...history,
});

export const photos = pgTable('dk_menu_photos', {
  ...ids,
  jpeg: bytes('jpeg').notNull(),
  createdAt,
});

export const items = pgTable('dk_menu_items', {
  ...ids,
  categoryId: uuid('category_id').notNull(),
  taxId: uuid('tax_id').notNull(),
  photoId: uuid('photo_id'),
  name: text('name').notNull(),
  description: text('description'),
  diet: text('diet').$type<'veg' | 'egg' | 'non_veg'>().notNull(),
  soldBy: text('sold_by').$type<'piece' | 'weight'>().notNull(),
  channels: text('channels')
    .array()
    .$type<Channel[]>()
    .notNull()
    .default(sql`'{dine_in,parcel,delivery}'`),
  pricePaise: integer('price_paise'),
  parcelPaise: integer('parcel_paise'),
  deliveryPaise: integer('delivery_paise'),
  ...soldOut,
  position,
  ...history,
});

export const variants = pgTable('dk_menu_variants', {
  ...ids,
  itemId: uuid('item_id').notNull(),
  name: text('name').notNull(),
  pricePaise: integer('price_paise').notNull(),
  parcelPaise: integer('parcel_paise'),
  deliveryPaise: integer('delivery_paise'),
  ...soldOut,
  position,
  archivedAt,
});

export const groups = pgTable('dk_menu_groups', {
  ...ids,
  itemId: uuid('item_id').notNull(),
  name: text('name').notNull(),
  min: integer('min_count').notNull(),
  max: integer('max_count').notNull(),
  position,
  archivedAt,
});

export const choices = pgTable('dk_menu_choices', {
  ...ids,
  groupId: uuid('group_id').notNull(),
  name: text('name').notNull(),
  pricePaise: integer('price_paise').notNull(),
  ...soldOut,
  position,
  archivedAt,
});

export const comboParts = pgTable('dk_menu_combo_parts', {
  ...linkIds,
  comboId: uuid('combo_id').notNull(),
  itemId: uuid('item_id').notNull(),
  count: integer('count').notNull(),
  position,
});

export const timedMenus = pgTable('dk_menu_timed_menus', {
  ...ids,
  name: text('name').notNull(),
  fromMinute: integer('from_minute').notNull(),
  toMinute: integer('to_minute').notNull(),
  days: integer('days').array().notNull(),
  ...history,
});

export const timedItems = pgTable('dk_menu_timed_items', {
  ...linkIds,
  timedMenuId: uuid('timed_menu_id').notNull(),
  itemId: uuid('item_id').notNull(),
});

/** What is different at one outlet. `targetId` is a dish, a size or an add-on. */
export const outletItems = pgTable('dk_menu_outlet_items', {
  ...linkIds,
  outletId: uuid('outlet_id').notNull(),
  targetId: uuid('target_id').notNull(),
  pricePaise: integer('price_paise'),
  parcelPaise: integer('parcel_paise'),
  deliveryPaise: integer('delivery_paise'),
  leftOut: boolean('left_out').notNull().default(false),
  ...soldOut,
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const soldOutMarks = pgTable('dk_menu_sold_out_marks', {
  ...ids,
  itemId: uuid('item_id').notNull(),
  targetId: uuid('target_id').notNull(),
  soldOut: boolean('sold_out').notNull(),
  markedAt: timestamp('marked_at', { withTimezone: true }).notNull(),
  applied: boolean('applied').notNull(),
  staffId: uuid('staff_id'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .default(sql`clock_timestamp()`),
});

export const changes = pgTable('dk_menu_changes', {
  ...ids,
  action: text('action').notNull(),
  requestHash: text('request_hash').notNull(),
  answer: jsonb('answer').$type<object>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .default(sql`clock_timestamp()`),
});

export const look = pgTable('dk_menu_look', {
  ...ids,
  theme: text('theme').$type<'plain' | 'warm' | 'dark'>().notNull(),
  showPhotos: boolean('show_photos').notNull(),
  logoId: uuid('logo_id'),
  coverId: uuid('cover_id'),
  version: integer('version').notNull().default(1),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
