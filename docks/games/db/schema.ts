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

// Names and types only. Keys, checks and row rules live in db/migrations.

export const END_REASONS = ['wrong_guest', 'mistake', 'misuse'] as const;
export type EndReason = (typeof END_REASONS)[number] | 'bill_void';
export type Kind = 'scratch' | 'streak' | 'referral';
export type Every = 'day' | 'week' | 'month';
export type WinEnd = 'given' | 'bill_void' | 'guest_removed';
export interface Prize {
  /** Stays with the prize when the owner changes the game. */
  readonly id: string;
  readonly name: string;
  /** What it costs the restaurant. It counts towards the budget. */
  readonly costPaise: number;
  /** Scratch cards: how many of 1,000 win it. Otherwise 1000. */
  readonly chance: number;
  /** So many in all. Null: as many as the budget allows. */
  readonly most: number | null;
  /** Bring a friend: whose it is. Otherwise `guest`. */
  readonly who: 'guest' | 'friend';
}

const at = (column: string) => timestamp(column, { withTimezone: true });
const paise = (column: string) => bigint(column, { mode: 'number' });
const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const by = { staffId: uuid('staff_id'), deviceId: uuid('device_id') };
const createdAt = at('created_at').notNull().defaultNow();

export const terms = pgTable('dk_games_terms', {
  ...ids,
  gameId: uuid('game_id').notNull(),
  firstDay: date('first_day').notNull(),
  kind: text('kind').$type<Kind>().notNull(),
  active: boolean('active').notNull(),
  prizes: jsonb('prizes').$type<readonly Prize[]>().notNull(),
  budgetPaise: paise('budget_paise').notNull(),
  minSpendPaise: paise('min_spend_paise'),
  lastDay: date('last_day'),
  prizeDays: integer('prize_days').notNull(),
  every: text('every').$type<Every>(),
  times: integer('times'),
  mostFriends: integer('most_friends'),
  staffId: uuid('staff_id'),
  createdAt,
});

export const members = pgTable('dk_games_members', {
  ...ids,
  customerId: uuid('customer_id').notNull(),
  code: text('code').notNull(),
  inviteCode: text('invite_code').notNull(),
  ...by,
  createdAt,
});

export const bills = pgTable('dk_games_bills', {
  ...ids,
  groupId: uuid('group_id'),
  referenceMark: text('reference_mark'),
  day: date('day').notNull(),
  spentPaise: paise('spent_paise').notNull(),
  ...by,
  createdAt,
});

export const visits = pgTable('dk_games_visits', {
  ...ids,
  billId: uuid('bill_id').notNull(),
  memberId: uuid('member_id').notNull(),
  turn: integer('turn').notNull(),
  ...by,
  visitedAt: at('visited_at').notNull(),
  createdAt,
});

export const visitEnds = pgTable('dk_games_visit_ends', {
  ...ids,
  visitId: uuid('visit_id').notNull(),
  reason: text('reason').$type<EndReason>().notNull(),
  ...by,
  approvedBy: uuid('approved_by'),
  endedAt: at('ended_at').notNull(),
  createdAt,
});

export const cards = pgTable('dk_games_cards', {
  ...ids,
  billId: uuid('bill_id').notNull(),
  termsId: uuid('terms_id').notNull(),
  code: text('code').notNull(),
  drawn: integer('drawn').notNull(),
  ...by,
  playedAt: at('played_at').notNull(),
  createdAt,
});

export const referrals = pgTable('dk_games_referrals', {
  ...ids,
  gameId: uuid('game_id').notNull(),
  memberId: uuid('member_id').notNull(),
  friendId: uuid('friend_id').notNull(),
  visitId: uuid('visit_id').notNull(),
  createdAt,
});

export const wins = pgTable('dk_games_wins', {
  ...ids,
  gameId: uuid('game_id').notNull(),
  termsId: uuid('terms_id').notNull(),
  kind: text('kind').$type<Kind>().notNull(),
  prizeId: uuid('prize_id').notNull(),
  name: text('name').notNull(),
  costPaise: paise('cost_paise').notNull(),
  cardId: uuid('card_id'),
  memberId: uuid('member_id'),
  visitId: uuid('visit_id'),
  throughDay: date('through_day'),
  lastDay: date('last_day').notNull(),
  wonAt: at('won_at').notNull(),
  createdAt,
});

export const winEnds = pgTable('dk_games_win_ends', {
  ...ids,
  winId: uuid('win_id').notNull(),
  why: text('why').$type<WinEnd>().notNull(),
  ...by,
  endedAt: at('ended_at').notNull(),
  createdAt,
});
