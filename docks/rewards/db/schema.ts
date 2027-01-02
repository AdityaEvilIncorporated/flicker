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
export type PointsEnd = 'never' | 'months' | 'date';
export type OfferKind = 'automatic' | 'coupon' | 'happy_hour';
export type DiscountKind = 'percent' | 'amount';
export type MoveWhy = 'earned' | 'taken_back' | 'used' | 'returned' | 'settled';
export type CreditWhy = 'sold' | 'used' | 'returned' | 'paid_out' | 'undone';
export interface Level {
  readonly name: string;
  readonly fromPoints: number;
  /** 150: one and a half times the points. */
  readonly percent: number;
}

const at = (column: string) => timestamp(column, { withTimezone: true });
const paise = (column: string) => bigint(column, { mode: 'number' });
const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const by = { staffId: uuid('staff_id'), deviceId: uuid('device_id') };
const createdAt = at('created_at').notNull().defaultNow();

export const pointRules = pgTable('dk_rewards_point_rules', {
  ...ids,
  active: boolean('active').notNull(),
  earnPaise: paise('earn_paise').notNull(),
  pointPaise: paise('point_paise').notNull(),
  leastPoints: integer('least_points').notNull(),
  mostPercent: integer('most_percent').notNull(),
  ends: text('ends').$type<PointsEnd>().notNull(),
  endMonths: integer('end_months'),
  endDate: text('end_date'),
  levels: jsonb('levels').$type<readonly Level[]>().notNull().default([]),
  staffId: uuid('staff_id'),
  createdAt,
});

export const members = pgTable('dk_rewards_members', {
  ...ids,
  customerId: uuid('customer_id').notNull(),
  code: text('code').notNull(),
  ...by,
  createdAt,
});

export const visits = pgTable('dk_rewards_visits', {
  ...ids,
  memberId: uuid('member_id').notNull(),
  groupId: uuid('group_id'),
  referenceMark: text('reference_mark'),
  spentPaise: paise('spent_paise'),
  day: date('day').notNull(),
  turn: integer('turn').notNull(),
  ...by,
  visitedAt: at('visited_at').notNull(),
  createdAt,
});

export const visitEnds = pgTable('dk_rewards_visit_ends', {
  ...ids,
  visitId: uuid('visit_id').notNull(),
  reason: text('reason').$type<EndReason>().notNull(),
  ...by,
  approvedBy: uuid('approved_by'),
  endedAt: at('ended_at').notNull(),
  createdAt,
});

export const lots = pgTable('dk_rewards_lots', {
  ...ids,
  memberId: uuid('member_id').notNull(),
  visitId: uuid('visit_id').notNull(),
  earnPaise: paise('earn_paise').notNull(),
  percent: integer('percent').notNull(),
  lastDay: date('last_day'),
  earnedAt: at('earned_at').notNull(),
  createdAt,
});

export const moves = pgTable('dk_rewards_moves', {
  ...ids,
  memberId: uuid('member_id').notNull(),
  lotId: uuid('lot_id').notNull(),
  why: text('why').$type<MoveWhy>().notNull(),
  points: integer('points').notNull(),
  visitId: uuid('visit_id'),
  useId: uuid('use_id'),
  movedAt: at('moved_at').notNull(),
  createdAt,
});

export const offers = pgTable('dk_rewards_offers', {
  ...ids,
  kind: text('kind').$type<OfferKind>().notNull(),
  code: text('code'),
  staffId: uuid('staff_id'),
  createdAt,
});

export const offerTerms = pgTable('dk_rewards_offer_terms', {
  ...ids,
  offerId: uuid('offer_id').notNull(),
  active: boolean('active').notNull(),
  name: text('name').notNull(),
  discountKind: text('discount_kind').$type<DiscountKind>().notNull(),
  discountValue: paise('discount_value').notNull(),
  mostPaise: paise('most_paise'),
  minSpendPaise: paise('min_spend_paise'),
  firstDay: date('first_day'),
  lastDay: date('last_day'),
  totalLimit: integer('total_limit'),
  guestLimit: integer('guest_limit'),
  everyVisits: integer('every_visits'),
  days: integer('days'),
  fromMinute: integer('from_minute'),
  toMinute: integer('to_minute'),
  staffId: uuid('staff_id'),
  createdAt,
});

export const gifts = pgTable('dk_rewards_gifts', {
  ...ids,
  memberId: uuid('member_id').notNull(),
  code: text('code').notNull(),
  name: text('name').notNull(),
  discountKind: text('discount_kind').$type<DiscountKind>().notNull(),
  discountValue: paise('discount_value').notNull(),
  mostPaise: paise('most_paise'),
  minSpendPaise: paise('min_spend_paise'),
  lastDay: date('last_day').notNull(),
  ...by,
  givenAt: at('given_at').notNull(),
  endedAt: at('ended_at'),
  createdAt,
});

export const picks = pgTable('dk_rewards_picks', {
  ...ids,
  memberId: uuid('member_id'),
  offerId: uuid('offer_id'),
  termsId: uuid('terms_id'),
  points: integer('points'),
  giftId: uuid('gift_id'),
  name: text('name').notNull(),
  subtotalPaise: paise('subtotal_paise').notNull(),
  orderIds: uuid('order_ids').array().notNull(),
  discountKind: text('discount_kind').$type<DiscountKind>().notNull(),
  discountValue: paise('discount_value').notNull(),
  amountPaise: paise('amount_paise').notNull(),
  ...by,
  pickedAt: at('picked_at').notNull(),
  createdAt,
});

export const uses = pgTable('dk_rewards_uses', {
  ...ids,
  memberId: uuid('member_id'),
  offerId: uuid('offer_id'),
  giftId: uuid('gift_id'),
  billId: uuid('bill_id'),
  groupId: uuid('group_id'),
  visitId: uuid('visit_id'),
  amountPaise: paise('amount_paise').notNull(),
  ...by,
  usedAt: at('used_at').notNull(),
  createdAt,
});

export const useEnds = pgTable('dk_rewards_use_ends', {
  ...ids,
  useId: uuid('use_id').notNull(),
  endedAt: at('ended_at').notNull(),
  createdAt,
});

export const credit = pgTable('dk_rewards_credit', {
  ...ids,
  memberId: uuid('member_id').notNull(),
  why: text('why').$type<CreditWhy>().notNull(),
  amountPaise: paise('amount_paise').notNull(),
  method: text('method').$type<'cash' | 'upi' | 'card'>(),
  billId: uuid('bill_id'),
  groupId: uuid('group_id'),
  billNumber: text('bill_number'),
  undoesId: uuid('undoes_id'),
  ...by,
  approvedBy: uuid('approved_by'),
  movedAt: at('moved_at').notNull(),
  createdAt,
});
