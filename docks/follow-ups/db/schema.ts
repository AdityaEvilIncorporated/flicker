import { boolean, date, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import type { GiftTerms, SentGift } from '../gift';

// Names and types only. Keys, checks and row rules live in db/migrations.

export const KINDS = ['birthday', 'thank_you', 'win_back'] as const;
export type Kind = (typeof KINDS)[number];
/** With the offer that a manager sends to many. */
export const MESSAGE_KINDS = [...KINDS, 'offer'] as const;
export type MessageKind = (typeof MESSAGE_KINDS)[number];
export const AUDIENCES = ['all', 'regulars', 'away'] as const;
export type Audience = (typeof AUDIENCES)[number];
export type Way = 'tap' | 'automatic';
export type MessageState = 'open' | 'sent' | 'skipped' | 'cancelled' | 'failed';
export type VisitSource = 'rewards' | 'punch_card' | 'staff' | 'whatsapp';

const at = (column: string) => timestamp(column, { withTimezone: true });
const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const by = { staffId: uuid('staff_id'), deviceId: uuid('device_id') };
const createdAt = at('created_at').notNull().defaultNow();

export const rules = pgTable('dk_follow_ups_rules', {
  ...ids,
  way: text('way').$type<Way>().notNull(),
  mostMessages: integer('most_messages').notNull(),
  fromMinute: integer('from_minute').notNull(),
  toMinute: integer('to_minute').notNull(),
  reviewUrl: text('review_url'),
  staffId: uuid('staff_id'),
  createdAt,
});

export const templates = pgTable('dk_follow_ups_templates', {
  ...ids,
  kind: text('kind').$type<Kind>().notNull(),
  active: boolean('active').notNull(),
  words: text('words').notNull(),
  afterHours: integer('after_hours'),
  afterDays: integer('after_days'),
  gift: jsonb('gift').$type<GiftTerms>(),
  staffId: uuid('staff_id'),
  createdAt,
});

export const guests = pgTable('dk_follow_ups_guests', {
  ...ids,
  customerId: uuid('customer_id').notNull(),
  code: text('code').notNull(),
  birthday: text('birthday'),
  chatConsentId: uuid('chat_consent_id'),
  ...by,
  createdAt,
});

export const visits = pgTable('dk_follow_ups_visits', {
  ...ids,
  guestId: uuid('guest_id').notNull(),
  source: text('source').$type<VisitSource>().notNull(),
  day: date('day').notNull(),
  visitedAt: at('visited_at').notNull(),
  endedAt: at('ended_at'),
  ...by,
  createdAt,
});

export const offers = pgTable('dk_follow_ups_offers', {
  ...ids,
  audience: text('audience').$type<Audience>().notNull(),
  gift: jsonb('gift').$type<GiftTerms>().notNull(),
  staffId: uuid('staff_id'),
  begunAt: at('begun_at').notNull(),
  stoppedAt: at('stopped_at'),
  createdAt,
});

export const offerGuests = pgTable('dk_follow_ups_offer_guests', {
  ...ids,
  offerId: uuid('offer_id').notNull(),
  guestId: uuid('guest_id').notNull(),
  createdAt,
});

export const messages = pgTable('dk_follow_ups_messages', {
  ...ids,
  guestId: uuid('guest_id').notNull(),
  kind: text('kind').$type<MessageKind>().notNull(),
  about: text('about').notNull(),
  templateId: uuid('template_id'),
  offerId: uuid('offer_id'),
  gift: jsonb('gift').$type<SentGift>(),
  way: text('way').$type<Way>().notNull(),
  state: text('state').$type<MessageState>().notNull(),
  problem: text('problem'),
  providerId: text('provider_id'),
  ...by,
  begunAt: at('begun_at').notNull(),
  decidedAt: at('decided_at'),
  deliveredAt: at('delivered_at'),
  readAt: at('read_at'),
  undeliveredAt: at('undelivered_at'),
  undeliveredFor: text('undelivered_for'),
  createdAt,
});

export const replies = pgTable('dk_follow_ups_replies', {
  ...ids,
  providerId: text('provider_id').notNull(),
  customerId: uuid('customer_id').notNull(),
  messageId: uuid('message_id'),
  kind: text('kind').$type<'start' | 'text' | 'button' | 'other'>().notNull(),
  body: text('body'),
  isStop: boolean('is_stop').notNull(),
  receivedAt: at('received_at').notNull(),
  seenAt: at('seen_at'),
  createdAt,
});

export const answers = pgTable('dk_follow_ups_answers', {
  ...ids,
  customerId: uuid('customer_id').notNull(),
  body: text('body'),
  state: text('state').$type<'open' | 'sent' | 'failed'>().notNull(),
  problem: text('problem'),
  providerId: text('provider_id'),
  ...by,
  begunAt: at('begun_at').notNull(),
  byWhom: text('by_whom').$type<'staff' | 'assistant'>().notNull().default('staff'),
  topic: text('topic'),
  createdAt,
});

export interface Topic {
  readonly id: string;
  readonly title: string;
  readonly words: string;
}
export const assistants = pgTable('dk_follow_ups_assistants', {
  ...ids,
  active: boolean('active').notNull(),
  topics: jsonb('topics').$type<readonly Topic[]>().notNull(),
  staffId: uuid('staff_id'),
  createdAt,
});

export const feedback = pgTable('dk_follow_ups_feedback', {
  ...ids,
  guestId: uuid('guest_id').notNull(),
  customerId: uuid('customer_id').notNull(),
  messageId: uuid('message_id'),
  day: date('day').notNull(),
  rating: integer('rating').notNull(),
  comment: text('comment'),
  seenAt: at('seen_at'),
  seenBy: uuid('seen_by'),
  createdAt,
});

export const stops = pgTable('dk_follow_ups_stops', {
  ...ids,
  guestId: uuid('guest_id').notNull(),
  byWhom: text('by_whom').$type<'guest' | 'staff'>().notNull(),
  messageId: uuid('message_id'),
  ...by,
  stoppedAt: at('stopped_at').notNull(),
  createdAt,
});
