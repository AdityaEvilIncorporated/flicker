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

// Names and types only. Keys, checks and row rules live in db/migrations.

export const REASONS = [
  'wrong_card',
  'given_twice',
  'order_cancelled',
  'misuse',
  'mistake',
] as const;
export type Reason = (typeof REASONS)[number];
export type RewardKind = 'full_card' | 'birthday';

const at = (column: string) => timestamp(column, { withTimezone: true });
const paise = (column: string) => bigint(column, { mode: 'number' });
const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const by = { staffId: uuid('staff_id'), deviceId: uuid('device_id') };
const createdAt = at('created_at').notNull().defaultNow();

/** How the guest's card looks. */
export const THEMES = ['plain', 'leaf', 'spice', 'night'] as const;
export type Theme = (typeof THEMES)[number];

export const rules = pgTable('dk_punch_card_rules', {
  ...ids,
  active: boolean('active').notNull(),
  stampsNeeded: integer('stamps_needed').notNull(),
  reward: text('reward').notNull(),
  minSpendPaise: paise('min_spend_paise'),
  rewardDays: integer('reward_days'),
  birthdayReward: text('birthday_reward'),
  birthdayDays: integer('birthday_days'),
  theme: text('theme').$type<Theme>().notNull().default('plain'),
  staffId: uuid('staff_id'),
  createdAt,
});

export const cards = pgTable('dk_punch_card_cards', {
  ...ids,
  customerId: uuid('customer_id').notNull(),
  code: text('code').notNull(),
  birthday: text('birthday'),
  ...by,
  createdAt,
});

export const stamps = pgTable('dk_punch_card_stamps', {
  ...ids,
  cardId: uuid('card_id').notNull(),
  customerId: uuid('customer_id').notNull(),
  orderId: uuid('order_id'),
  sittingId: uuid('sitting_id'),
  billId: uuid('bill_id'),
  orderIds: uuid('order_ids').array().notNull().default([]),
  referenceMark: text('reference_mark'),
  reference: text('reference'),
  spentPaise: paise('spent_paise'),
  day: date('day').notNull(),
  turn: integer('turn').notNull(),
  madeOffline: boolean('made_offline').notNull(),
  ...by,
  givenAt: at('given_at').notNull(),
  createdAt,
});

export const rewards = pgTable('dk_punch_card_rewards', {
  ...ids,
  cardId: uuid('card_id').notNull(),
  kind: text('kind').$type<RewardKind>().notNull(),
  words: text('words').notNull(),
  stampsUsed: integer('stamps_used').notNull(),
  stampIds: uuid('stamp_ids').array().notNull().default([]),
  birthdayYear: integer('birthday_year'),
  lastDay: date('last_day'),
  ...by,
  earnedAt: at('earned_at').notNull(),
  createdAt,
});

export const uses = pgTable('dk_punch_card_uses', {
  ...ids,
  cardId: uuid('card_id').notNull(),
  rewardId: uuid('reward_id').notNull(),
  confirmedBy: text('confirmed_by').$type<'staff'>().notNull(),
  ...by,
  usedAt: at('used_at').notNull(),
  createdAt,
});

export const takenBack = pgTable('dk_punch_card_taken_back', {
  ...ids,
  cardId: uuid('card_id').notNull(),
  stampId: uuid('stamp_id'),
  rewardId: uuid('reward_id'),
  reason: text('reason').$type<Reason>().notNull(),
  stampsBack: integer('stamps_back').notNull().default(0),
  ...by,
  approvedBy: uuid('approved_by'),
  takenBackAt: at('taken_back_at').notNull(),
  createdAt,
});
