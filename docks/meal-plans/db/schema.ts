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
import type { BackReason, EndReason, Paid, Time } from '../rules';

// Names and types only. Keys, checks and row rules live in db/migrations.

const at = (column: string) => timestamp(column, { withTimezone: true });
const paise = (column: string) => bigint(column, { mode: 'number' });
const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const by = { staffId: uuid('staff_id'), deviceId: uuid('device_id') };
const createdAt = at('created_at').notNull().defaultNow();
const terms = {
  name: text('name').notNull(),
  meals: integer('meals').notNull(),
  times: text('times').array().$type<Time[]>().notNull(),
  days: integer('days').notNull(),
  pricePaise: paise('price_paise').notNull(),
};

export const plans = pgTable('dk_meal_plans_plans', {
  ...ids,
  ...terms,
  active: boolean('active').notNull(),
  createdAt,
});

export const guests = pgTable('dk_meal_plans_guests', {
  ...ids,
  customerId: uuid('customer_id').notNull(),
  code: text('code').notNull(),
  createdAt,
});

export const passes = pgTable('dk_meal_plans_passes', {
  ...ids,
  guestId: uuid('guest_id').notNull(),
  planId: uuid('plan_id').notNull(),
  ...terms,
  paidHow: text('paid_how').$type<Paid>().notNull(),
  firstDay: date('first_day').notNull(),
  ...by,
  soldAt: at('sold_at').notNull(),
  createdAt,
});

export const meals = pgTable('dk_meal_plans_meals', {
  ...ids,
  guestId: uuid('guest_id').notNull(),
  passId: uuid('pass_id').notNull(),
  day: date('day').notNull(),
  time: text('time').$type<Time>().notNull(),
  turn: integer('turn').notNull(),
  approvedBy: uuid('approved_by'),
  ...by,
  usedAt: at('used_at').notNull(),
  createdAt,
});

export const takenBack = pgTable('dk_meal_plans_taken_back', {
  ...ids,
  reason: text('reason').$type<BackReason>().notNull(),
  approvedBy: uuid('approved_by'),
  ...by,
  at: at('at').notNull(),
  createdAt,
});

export const pauses = pgTable('dk_meal_plans_pauses', {
  ...ids,
  passId: uuid('pass_id').notNull(),
  fromDay: date('from_day').notNull(),
  ...by,
  at: at('at').notNull(),
  createdAt,
});

export const resumes = pgTable('dk_meal_plans_resumes', {
  ...ids,
  day: date('day').notNull(),
  ...by,
  at: at('at').notNull(),
  createdAt,
});

export const ends = pgTable('dk_meal_plans_ends', {
  ...ids,
  reason: text('reason').$type<EndReason>().notNull(),
  refundPaise: paise('refund_paise').notNull(),
  refundHow: text('refund_how').$type<Paid>(),
  approvedBy: uuid('approved_by'),
  ...by,
  at: at('at').notNull(),
  createdAt,
});

export const reminders = pgTable('dk_meal_plans_reminders', {
  ...ids,
  passId: uuid('pass_id').notNull(),
  ...by,
  at: at('at').notNull(),
  createdAt,
});
