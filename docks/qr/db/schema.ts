import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  integer,
  jsonb,
  pgTable,
  smallint,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import type {
  Amount,
  CallReason,
  Channel,
  OrderLine,
  OrderStage,
  PricedLine,
} from '@flicker/schemas';

export type QrPlaceKind = 'table' | 'room' | 'outdoor';
export type QrPlaceOwner = 'spot' | 'table';
export type QrCartStatus = 'open' | 'closed';
export type QrCartItemState = 'active' | 'removed' | 'sent';
export type QrOrderStatus = 'waiting' | 'accepted' | 'rejected' | 'withdrawn';
export type QrOrderStorage = 'waiting' | 'orders_dock' | 'kept' | 'closed';
export type QrAcceptedByKind = 'staff' | 'owner' | 'auto';
export type QrDecidedByKind = 'staff' | 'owner' | 'system';
export type QrHistoryAction =
  | 'sent'
  | 'edited'
  | 'accepted'
  | 'auto_accepted'
  | 'rejected'
  | 'withdrawn'
  | 'stage_changed'
  | 'marked_paid'
  | 'seated'
  | 'sitting_merged'
  | 'sent_offline'
  | 'change_proposed'
  | 'change_agreed'
  | 'change_declined'
  | 'change_confirmed'
  | 'change_withdrawn'
  | 'disputed'
  | 'dispute_closed';
export type QrHistoryActorKind = 'diner' | 'staff' | 'owner' | 'system';

export interface QrChosenChoice {
  readonly choiceId: string;
  readonly count: number;
}

export interface QrPricedChoice {
  readonly name: string;
  readonly count: number;
  readonly unitPaise: number;
}

export interface QrComboPart {
  readonly itemId: string;
  readonly categoryId: string;
  readonly name: string;
  readonly count: number;
}

/** An `edit` holds the whole new list of a waiting order, an `add` only what is added to an accepted one. */
export type QrChangeKind = 'edit' | 'add';
/** `queued`: from Orders, and asked once the guests have answered what waits before it. */
export type QrChangeStatus =
  'queued' | 'waiting' | 'agreed' | 'confirmed_at_table' | 'declined' | 'withdrawn' | 'closed';

/** A line as Menu priced it when staff proposed it, and what was chosen to get there. */
export interface QrChangeLine extends PricedLine {
  readonly variantId: string | null;
  readonly chosenChoices: readonly QrChosenChoice[];
}

/** A line as the Orders dock gave it: with its course, and without an item if it was typed. */
export interface QrAskedLine extends OrderLine {
  readonly variantId: string | null;
  readonly chosenChoices: readonly QrChosenChoice[];
}

// Names and types only. Keys, checks and row rules live in db/migrations.

export const dkQrPlaces = pgTable('dk_qr_places', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  kind: text('kind').$type<QrPlaceKind>().notNull(),
  name: text('name').notNull(),
  section: text('section'),
  active: boolean('active').notNull().default(true),
  sittingId: uuid('sitting_id'),
  sittingStartedAt: timestamp('sitting_started_at', { withTimezone: true }),
  /** To try things out, where Tables is off. Set once. */
  practice: boolean('practice').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

/** Every place that was given a practice code, of this dock or of Tables. */
export const dkQrPracticePlaces = pgTable('dk_qr_practice_places', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dkQrSittings = pgTable('dk_qr_sittings', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  ownerKind: text('owner_kind').$type<QrPlaceOwner>().notNull(),
  placeId: uuid('place_id').notNull(),
  placeName: text('place_name').notNull(),
  startedAt: timestamp('started_at', { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  mergedIntoSittingId: uuid('merged_into_sitting_id'),
  endedByStaffId: uuid('ended_by_staff_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const dkQrCarts = pgTable('dk_qr_carts', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  placeId: uuid('place_id').notNull(),
  sittingId: uuid('sitting_id'),
  version: integer('version').notNull().default(1),
  status: text('status').$type<QrCartStatus>().notNull().default('open'),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dkQrVisitLinks = pgTable('dk_qr_visit_links', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  visitId: uuid('visit_id').notNull(),
  placeId: uuid('place_id').notNull(),
  sittingId: uuid('sitting_id'),
  cartId: uuid('cart_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dkQrCartItems = pgTable('dk_qr_cart_items', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  cartId: uuid('cart_id').notNull(),
  itemId: uuid('item_id').notNull(),
  variantId: uuid('variant_id'),
  choices: jsonb('choices').$type<QrChosenChoice[]>().notNull().default([]),
  amount: jsonb('amount').$type<Amount>().notNull(),
  note: text('note'),
  addedByVisitId: uuid('added_by_visit_id').notNull(),
  state: text('state').$type<QrCartItemState>().notNull().default('active'),
  sentOrderId: uuid('sent_order_id'),
  removedAt: timestamp('removed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dkQrOrders = pgTable('dk_qr_orders', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  placeId: uuid('place_id').notNull(),
  placeKind: text('place_kind').$type<QrPlaceKind>().notNull(),
  placeName: text('place_name').notNull(),
  placeOwner: text('place_owner').$type<QrPlaceOwner>().notNull(),
  sittingId: uuid('sitting_id'),
  sentByVisitId: uuid('sent_by_visit_id').notNull(),
  channel: text('channel').$type<Channel>().notNull().default('dine_in'),
  status: text('status').$type<QrOrderStatus>().notNull(),
  storage: text('storage').$type<QrOrderStorage>().notNull(),
  stage: text('stage').$type<OrderStage>().notNull(),
  markedPaid: boolean('marked_paid').notNull().default(false),
  /** Sent from a practice code: never made or charged, never counted. Set once. */
  practice: boolean('practice').notNull().default(false),
  note: text('note'),
  totalPaise: bigint('total_paise', { mode: 'number' }).notNull(),
  rejectReason: text('reject_reason'),
  autoAccepted: boolean('auto_accepted').notNull().default(false),
  acceptedByStaffId: uuid('accepted_by_staff_id'),
  acceptedByKind: text('accepted_by_kind').$type<QrAcceptedByKind>(),
  acceptedAt: timestamp('accepted_at', { withTimezone: true }),
  decidedByStaffId: uuid('decided_by_staff_id'),
  decidedByKind: text('decided_by_kind').$type<QrDecidedByKind>(),
  rejectedAt: timestamp('rejected_at', { withTimezone: true }),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
  withdrawnByVisitId: uuid('withdrawn_by_visit_id'),
  sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
  scannedAt: timestamp('scanned_at', { withTimezone: true }),
  editedAt: timestamp('edited_at', { withTimezone: true }),
  revision: integer('revision').notNull().default(1),
  reminders: integer('reminders').notNull().default(0),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const dkQrOrderLines = pgTable('dk_qr_order_lines', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  orderId: uuid('order_id').notNull(),
  itemId: uuid('item_id').notNull(),
  categoryId: uuid('category_id').notNull(),
  variantId: uuid('variant_id'),
  name: text('name').notNull(),
  variantName: text('variant_name'),
  chosenChoices: jsonb('chosen_choices').$type<QrChosenChoice[]>().notNull().default([]),
  pricedChoices: jsonb('priced_choices').$type<QrPricedChoice[]>().notNull().default([]),
  parts: jsonb('parts').$type<QrComboPart[]>().notNull().default([]),
  amount: jsonb('amount').$type<Amount>().notNull(),
  unitPaise: bigint('unit_paise', { mode: 'number' }).notNull(),
  linePaise: bigint('line_paise', { mode: 'number' }).notNull(),
  taxClass: text('tax_class').notNull(),
  note: text('note'),
  cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
  cancelledReason: text('cancelled_reason'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dkQrSendRequests = pgTable('dk_qr_send_requests', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  cartId: uuid('cart_id').notNull(),
  cartVersion: integer('cart_version').notNull(),
  orderId: uuid('order_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});

export const dkQrOrderHistory = pgTable('dk_qr_order_history', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  orderId: uuid('order_id').notNull(),
  action: text('action').$type<QrHistoryAction>().notNull(),
  actorKind: text('actor_kind').$type<QrHistoryActorKind>().notNull(),
  actorId: uuid('actor_id'),
  reason: text('reason'),
  snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
  at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
});

export const dkQrSuperWaiters = pgTable('dk_qr_super_waiters', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  staffId: uuid('staff_id').notNull(),
  active: boolean('active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export type QrCallClosedAs = 'done' | 'cancelled' | 'left' | 'merged';

export const dkQrCalls = pgTable('dk_qr_calls', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  placeId: uuid('place_id').notNull(),
  placeKind: text('place_kind').$type<QrPlaceKind>().notNull(),
  placeName: text('place_name').notNull(),
  placeOwner: text('place_owner').$type<QrPlaceOwner>().notNull(),
  sittingId: uuid('sitting_id'),
  reason: text('reason').$type<CallReason>().notNull(),
  note: text('note'),
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull(),
  openedByVisitId: uuid('opened_by_visit_id').notNull(),
  handlerStaffId: uuid('handler_staff_id'),
  alertLevel: smallint('alert_level').notNull().default(0),
  takenAt: timestamp('taken_at', { withTimezone: true }),
  takenByStaffId: uuid('taken_by_staff_id'),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedAs: text('closed_as').$type<QrCallClosedAs>(),
  closedByStaffId: uuid('closed_by_staff_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const dkQrService = pgTable('dk_qr_service', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  paused: boolean('paused').notNull().default(false),
  waitMinutes: integer('wait_minutes'),
  updatedByStaffId: uuid('updated_by_staff_id'),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const dkQrOrderChanges = pgTable('dk_qr_order_changes', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  orderId: uuid('order_id').notNull(),
  kind: text('kind').$type<QrChangeKind>().notNull(),
  status: text('status').$type<QrChangeStatus>().notNull().default('waiting'),
  /** `QrAskedLine` only when `askedIn` is `orders`. */
  lines: jsonb('lines').$type<(QrChangeLine | QrAskedLine)[]>().notNull(),
  askedIn: text('asked_in').$type<'qr' | 'orders'>().notNull().default('qr'),
  note: text('note'),
  reason: text('reason'),
  totalPaise: bigint('total_paise', { mode: 'number' }).notNull(),
  proposedByKind: text('proposed_by_kind').$type<'staff' | 'owner'>().notNull(),
  proposedByStaffId: uuid('proposed_by_staff_id'),
  proposedAt: timestamp('proposed_at', { withTimezone: true }).notNull().defaultNow(),
  decidedByKind: text('decided_by_kind').$type<QrHistoryActorKind>(),
  decidedById: uuid('decided_by_id'),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const dkQrDisputes = pgTable('dk_qr_disputes', {
  tenantId: uuid('tenant_id').notNull(),
  id: uuid('id').notNull(),
  orderId: uuid('order_id').notNull(),
  lineId: uuid('line_id').notNull(),
  lineName: text('line_name').notNull(),
  openedByVisitId: uuid('opened_by_visit_id').notNull(),
  openedAt: timestamp('opened_at', { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
  closedByStaffId: uuid('closed_by_staff_id'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const qrSchemaTables = [
  dkQrPlaces,
  dkQrPracticePlaces,
  dkQrSittings,
  dkQrCarts,
  dkQrVisitLinks,
  dkQrCartItems,
  dkQrOrders,
  dkQrOrderLines,
  dkQrSendRequests,
  dkQrOrderHistory,
  dkQrSuperWaiters,
  dkQrCalls,
  dkQrService,
  dkQrOrderChanges,
  dkQrDisputes,
] as const;
