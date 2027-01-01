import { sql } from 'drizzle-orm';
import type { ItemState } from '@flicker/schemas';
import { boolean, date, integer, jsonb, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';

// Names and types only. Keys, checks and row rules live in db/migrations.

const ids = { tenantId: uuid('tenant_id').notNull(), id: uuid('id').notNull() };
const moment = (name: string) => timestamp(name, { withTimezone: true });
const createdAt = moment('created_at').notNull().defaultNow();
const updatedAt = moment('updated_at').notNull().defaultNow();

export type TicketMark = 'new' | 'added' | 'cancelled' | 'held' | 'released';
export type OpenState = Exclude<ItemState, 'cancelled'>;

export const stations = pgTable('dk_kitchen_stations', {
  ...ids,
  name: text('name').notNull(),
  targetMinutes: integer('target_minutes').notNull(),
  screen: boolean('screen').notNull(),
  slip: boolean('slip').notNull(),
  spoken: boolean('spoken').notNull(),
  position: integer('position').notNull().default(0),
  archivedAt: moment('archived_at'),
  createdAt,
  updatedAt,
});

export const routes = pgTable('dk_kitchen_routes', {
  ...ids,
  kind: text('kind').$type<'item' | 'category'>().notNull(),
  stationId: uuid('station_id'),
  updatedAt,
});

export const orders = pgTable('dk_kitchen_orders', {
  ...ids,
  label: text('label').notNull(),
  typed: boolean('typed').notNull(),
  practice: boolean('practice').notNull().default(false),
  /** Not used any more: `recalledAt` says it better. */
  endedAt: moment('ended_at'),
  recalledAt: moment('recalled_at'),
  createdAt,
  updatedAt,
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const tickets = pgTable('dk_kitchen_tickets', {
  ...ids,
  orderId: uuid('order_id').notNull(),
  stationId: uuid('station_id').notNull(),
  batchId: uuid('batch_id').notNull(),
  mark: text('mark').$type<TicketMark>().notNull(),
  day: date('day').notNull(),
  number: integer('number').notNull(),
  itemIds: uuid('item_ids').array().notNull(),
  note: text('note'),
  reason: text('reason'),
  staffId: uuid('staff_id'),
  createdAt: moment('created_at').notNull(),
  toTell: boolean('to_tell').notNull(),
  toldAt: moment('told_at'),
  toldBy: uuid('told_by'),
  slipProblem: text('slip_problem').$type<'names' | 'no_slip'>(),
  doneAt: moment('done_at'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const items = pgTable('dk_kitchen_items', {
  ...ids,
  orderId: uuid('order_id').notNull(),
  lineId: uuid('line_id').notNull(),
  part: integer('part').notNull(),
  ticketId: uuid('ticket_id').notNull(),
  stationId: uuid('station_id').notNull(),
  menuItemId: uuid('menu_item_id'),
  name: text('name').notNull(),
  variantName: text('variant_name'),
  comboName: text('combo_name'),
  choices: jsonb('choices').$type<readonly { name: string; count: number }[]>().notNull(),
  note: text('note'),
  unit: text('unit').$type<'piece' | 'gram'>().notNull(),
  quantity: integer('quantity').notNull(),
  course: integer('course'),
  held: boolean('held').notNull(),
  state: text('state').$type<ItemState>().notNull().default('new'),
  startAt: moment('start_at'),
  extraMinutes: integer('extra_minutes').notNull().default(0),
  preparingAt: moment('preparing_at'),
  readyAt: moment('ready_at'),
  servedAt: moment('served_at'),
  cancelledAt: moment('cancelled_at'),
  cancelledFrom: text('cancelled_from').$type<OpenState>(),
  problemAt: moment('problem_at'),
  problemNote: text('problem_note'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const stoppedLines = pgTable('dk_kitchen_stopped_lines', {
  ...ids,
  orderId: uuid('order_id').notNull(),
  reason: text('reason').notNull(),
  createdAt: moment('created_at').notNull(),
});

export const slips = pgTable('dk_kitchen_slips', {
  ...ids,
  ticketId: uuid('ticket_id').notNull(),
  copy: boolean('copy').notNull(),
  createdAt: moment('created_at').notNull(),
  printedAt: moment('printed_at'),
  handedAt: moment('handed_at'),
  outletId: uuid('outlet_id').default(sql`app.own_outlet()`),
});

export const changes = pgTable('dk_kitchen_changes', {
  ...ids,
  action: text('action').notNull(),
  requestHash: text('request_hash').notNull(),
  answer: jsonb('answer').$type<object>().notNull(),
  createdAt,
});
