import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import {
  kitchenCalls,
  toTicketLine,
  type ChosenItem,
  type LineProblem,
  type OrderLine,
  type OrderStage,
  type PricedLine,
  NOT_STORABLE,
  storable,
} from '@flicker/schemas';
import { AppError, type StationEnv } from '@flicker/station';
import { sendEvent, type CallDock } from '@flicker/station/events';
import { readSettings } from '@flicker/station/settings';
import { can, getPrincipal, type Principal } from '@flicker/station/staff';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { z } from 'zod';
import {
  dkQrOrderHistory,
  dkQrOrderLines,
  dkQrOrders,
  dkQrSuperWaiters,
  type QrHistoryAction,
  type QrHistoryActorKind,
} from '../db/schema';
import { qrManifest } from '../manifest';
import { orderChanged } from './phones';

/** An array for Postgres. Drizzle would turn a plain one into a list of values. */
export const uuids = (ids: readonly string[]) => sql`${`{${ids.join(',')}}`}::uuid[]`;

/** Tells the other docks, and the open screens of staff. */
export async function tellOrder(
  tx: Tx,
  session: TenantSession,
  type: `qr.order.${'sent' | 'accepted' | 'rejected' | 'withdrawn' | 'stage_changed' | 'marked_paid'}`,
  orderId: string,
  changeId: string,
): Promise<void> {
  await sendEvent(tx, session, qrManifest, { type, recordId: orderId, changeId });
  await orderChanged(tx, session, orderId);
}

/** Nobody may take a practice order in the activity log for real money. */
export const logged = <const W extends string>(
  { practice }: Pick<OrderRow, 'practice'>,
  what: W,
): `qr.practice_${W}` | `qr.${W}` => (practice ? `qr.practice_${what}` : `qr.${what}`);

export const qrId = z.uuid().toLowerCase();
export const qrName = z.string().trim().min(1).max(120).refine(storable, NOT_STORABLE);
export const qrNote = z.string().trim().min(1).max(300).refine(storable, NOT_STORABLE).nullable();
export const qrAmount = z.discriminatedUnion('unit', [
  z.strictObject({ unit: z.literal('piece'), count: z.int().min(1).max(999) }),
  z.strictObject({ unit: z.literal('gram'), grams: z.int().min(1).max(1_000_000) }),
]);
export function noRepeats<T>(key: (entry: T) => string) {
  return (list: readonly T[]) => new Set(list.map(key)).size === list.length;
}

export const OPEN_ITEMS_LISTED = 50;
export const DEFAULT_MAX_WAITING = 5;
export const MIN_WAITING_LIMIT = 1;
export const MAX_WAITING_LIMIT = 50;

export type AcceptMode = 'every_order' | 'first_order';
export type ApproverMode = 'any_waiter' | 'super_waiters' | 'reception_or_manager' | 'manager_only';

export interface QrSettings {
  readonly acceptMode: AcceptMode;
  readonly approverMode: ApproverMode;
  readonly maxWaitingPerPlace: number;
}

export type OrderRow = typeof dkQrOrders.$inferSelect;
export type OrderLineRow = typeof dkQrOrderLines.$inferSelect;
export type OrderHistoryRow = typeof dkQrOrderHistory.$inferSelect;

const ACCEPT_MODES = new Set<string>(['every_order', 'first_order']);
const APPROVER_MODES = new Set<string>([
  'any_waiter',
  'super_waiters',
  'reception_or_manager',
  'manager_only',
]);

export async function readQrSettings(tx: Tx, session: TenantSession): Promise<QrSettings> {
  const raw = await readSettings(tx, session, qrManifest);
  const acceptMode: AcceptMode = ACCEPT_MODES.has(raw.acceptMode)
    ? (raw.acceptMode as AcceptMode)
    : 'every_order';
  const approverMode: ApproverMode = APPROVER_MODES.has(raw.approverMode)
    ? (raw.approverMode as ApproverMode)
    : 'any_waiter';
  const n = Number.isFinite(raw.maxWaitingPerPlace)
    ? Math.trunc(raw.maxWaitingPerPlace)
    : DEFAULT_MAX_WAITING;
  const maxWaitingPerPlace = Math.min(MAX_WAITING_LIMIT, Math.max(MIN_WAITING_LIMIT, n));
  return { acceptMode, approverMode, maxWaitingPerPlace };
}

export function requireActor(c: Context<StationEnv>): Principal {
  const principal = getPrincipal(c);
  if (principal === undefined) throw new AppError('UNAUTHORIZED');
  return principal;
}

/** Checks whether the signed-in staff member may accept, edit, or reject waiting QR orders. */
export async function assertMayApprove(
  tx: Tx,
  actor: Principal,
  mode: ApproverMode,
): Promise<void> {
  const ok = await mayApproveOrder(tx, actor, mode);
  if (!ok) throw new AppError('FORBIDDEN');
}

export async function mayApproveOrder(
  tx: Tx,
  actor: Principal,
  mode: ApproverMode,
): Promise<boolean> {
  switch (mode) {
    case 'any_waiter':
      return can(actor.role, 'orders.take');
    case 'reception_or_manager':
      return can(actor.role, 'bills.issue') || can(actor.role, 'tables.manage');
    case 'manager_only':
      return can(actor.role, 'tables.manage');
    case 'super_waiters': {
      if (can(actor.role, 'tables.manage')) return true;
      if (actor.kind !== 'staff' || !can(actor.role, 'orders.take')) return false;
      const [row] = await tx
        .select({ id: dkQrSuperWaiters.id })
        .from(dkQrSuperWaiters)
        .where(
          and(
            eq(dkQrSuperWaiters.tenantId, actor.tenantId),
            eq(dkQrSuperWaiters.staffId, actor.staffId),
            eq(dkQrSuperWaiters.active, true),
          ),
        );
      return row !== undefined;
    }
  }
}

export function actorKindOf(actor: Principal): 'staff' | 'owner' {
  return actor.kind === 'owner' ? 'owner' : 'staff';
}

export function actorStaffIdOf(actor: Principal): string | null {
  return actor.kind === 'staff' ? actor.staffId : null;
}

export function conflictWithProblems(
  c: Context<StationEnv>,
  problems: readonly LineProblem[],
): Response {
  return c.json(
    {
      error: {
        code: 'ITEMS_REFUSED',
        message: 'Some items need attention before continuing',
        requestId: c.get('requestId'),
      },
      problems,
    },
    409,
  );
}

export function conflictWithReason(
  c: Context<StationEnv>,
  reason: string,
  message: string,
  extra: Record<string, unknown> = {},
): Response {
  return c.json(
    {
      error: {
        code: 'CONFLICT',
        message,
        requestId: c.get('requestId'),
      },
      reason,
      ...extra,
    },
    409,
  );
}

export function chosenFromLine(line: OrderLineRow): ChosenItem {
  return {
    lineId: line.id,
    itemId: line.itemId,
    variantId: line.variantId,
    choices: line.chosenChoices.map((ch) => ({ choiceId: ch.choiceId, count: ch.count })),
    amount: line.amount,
    note: line.note,
  };
}

export function toOrderLine(line: OrderLineRow): OrderLine {
  return {
    lineId: line.id,
    itemId: line.itemId,
    categoryId: line.categoryId,
    name: line.name,
    variantName: line.variantName,
    choices: line.pricedChoices.map((ch) => ({
      name: ch.name,
      count: ch.count,
      unitPaise: ch.unitPaise,
    })),
    parts: line.parts.map((p) => ({ ...p })),
    amount: line.amount,
    unitPaise: line.unitPaise,
    linePaise: line.linePaise,
    taxClass: line.taxClass,
    note: line.note,
    course: null,
    hold: false,
  };
}

export function pricedToOrderLine(line: PricedLine): OrderLine {
  return {
    ...line,
    course: null,
    hold: false,
  };
}

export function serializeOrderLine(line: OrderLineRow) {
  return {
    lineId: line.id,
    itemId: line.itemId,
    categoryId: line.categoryId,
    variantId: line.variantId,
    name: line.name,
    variantName: line.variantName,
    chosenChoices: line.chosenChoices,
    choices: line.pricedChoices,
    parts: line.parts,
    amount: line.amount,
    unitPaise: line.unitPaise,
    linePaise: line.linePaise,
    taxClass: line.taxClass,
    note: line.note,
    cancelled:
      line.cancelledAt !== null
        ? { at: line.cancelledAt.toISOString(), reason: line.cancelledReason ?? 'removed' }
        : null,
  };
}

/** Without the internal id of whoever accepted it. */
export function serializeForDiner(order: OrderRow, lines: readonly OrderLineRow[]) {
  return {
    orderId: order.id,
    placeId: order.placeId,
    placeKind: order.placeKind,
    placeName: order.placeName,
    placeOwner: order.placeOwner,
    sittingId: order.sittingId,
    channel: order.channel,
    practice: order.practice,
    status: order.status,
    storage: order.storage,
    stage: order.stage,
    markedPaid: order.markedPaid,
    note: order.note,
    totalPaise: order.totalPaise,
    rejectReason: order.rejectReason,
    autoAccepted: order.autoAccepted,
    acceptedByKind: order.acceptedByKind,
    acceptedAt: order.acceptedAt?.toISOString() ?? null,
    rejectedAt: order.rejectedAt?.toISOString() ?? null,
    withdrawnAt: order.withdrawnAt?.toISOString() ?? null,
    sentAt: order.sentAt.toISOString(),
    editedAt: order.editedAt?.toISOString() ?? null,
    revision: order.revision,
    lines: lines.map(serializeOrderLine),
  };
}

export function serializeOrder(order: OrderRow, lines: readonly OrderLineRow[]) {
  return { ...serializeForDiner(order, lines), acceptedByStaffId: order.acceptedByStaffId };
}

export async function loadOrderLines(
  tx: Tx,
  session: TenantSession,
  orderId: string,
): Promise<OrderLineRow[]> {
  return tx
    .select()
    .from(dkQrOrderLines)
    .where(and(eq(dkQrOrderLines.tenantId, session.tenantId), eq(dkQrOrderLines.orderId, orderId)))
    .orderBy(asc(dkQrOrderLines.createdAt), asc(dkQrOrderLines.id));
}

export async function loadOrderHistory(
  tx: Tx,
  session: TenantSession,
  orderId: string,
): Promise<OrderHistoryRow[]> {
  return tx
    .select()
    .from(dkQrOrderHistory)
    .where(
      and(eq(dkQrOrderHistory.tenantId, session.tenantId), eq(dkQrOrderHistory.orderId, orderId)),
    )
    .orderBy(asc(dkQrOrderHistory.at), asc(dkQrOrderHistory.id));
}

export async function appendHistory(
  tx: Tx,
  session: TenantSession,
  entry: {
    readonly orderId: string;
    readonly action: QrHistoryAction;
    readonly actorKind: QrHistoryActorKind;
    readonly actorId: string | null;
    readonly reason?: string | null;
    readonly order: Pick<
      OrderRow,
      'status' | 'storage' | 'stage' | 'totalPaise' | 'markedPaid' | 'sittingId' | 'revision'
    >;
    readonly lines?: readonly OrderLineRow[];
  },
): Promise<void> {
  await tx.insert(dkQrOrderHistory).values({
    tenantId: session.tenantId,
    id: randomUUID(),
    orderId: entry.orderId,
    action: entry.action,
    actorKind: entry.actorKind,
    actorId: entry.actorId,
    reason: entry.reason ?? null,
    // Not the start of the transaction, which two steps in one would share.
    at: sql`clock_timestamp()`,
    snapshot: {
      status: entry.order.status,
      storage: entry.order.storage,
      stage: entry.order.stage,
      totalPaise: entry.order.totalPaise,
      markedPaid: entry.order.markedPaid,
      sittingId: entry.order.sittingId,
      revision: entry.order.revision,
      ...(entry.lines !== undefined
        ? {
            lines: entry.lines.map((l) => ({
              lineId: l.id,
              itemId: l.itemId,
              name: l.name,
              unitPaise: l.unitPaise,
              linePaise: l.linePaise,
              taxClass: l.taxClass,
              cancelled: l.cancelledAt !== null,
            })),
          }
        : {}),
    },
  });
}

export const KEPT_STAGE_ORDER: Readonly<Record<OrderStage, readonly OrderStage[]>> = {
  draft: ['accepted', 'cancelled'],
  waiting: ['accepted', 'cancelled'],
  accepted: ['preparing', 'ready', 'served', 'collected', 'cancelled'],
  preparing: ['ready', 'served', 'collected', 'cancelled'],
  ready: ['served', 'collected', 'cancelled'],
  served: ['collected'],
  collected: [],
  cancelled: [],
};

export const sameJson = (a: unknown, b: unknown): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

export class ItemsRefusedError extends Error {
  constructor(readonly problems: readonly LineProblem[]) {
    super('Items refused by Menu');
  }
}

export class DockConflictError extends Error {
  constructor(
    readonly reason: string,
    readonly publicMessage: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(publicMessage);
  }
}

export class MenuUnavailableError extends Error {
  constructor() {
    super('Menu is unavailable');
  }
}

/** Thrown when a sitting changed between unlocked discovery and acquiring locks, so the tx restarts cleanly. */
export class RetryLockError extends Error {
  constructor() {
    super('Sitting changed while acquiring lock');
  }
}

const MAX_LOCK_RETRIES = 5;

/** Postgres stopped this one of two that waited for each other. Nothing of it was saved. */
function wasDeadlock(err: unknown): boolean {
  for (let e = err, i = 0; e instanceof Error && i < 4; e = e.cause, i++) {
    if ((e as { code?: unknown }).code === '40P01') return true;
  }
  return false;
}

export async function runWithLockRetry<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= MAX_LOCK_RETRIES; attempt++) {
    try {
      return await work();
    } catch (err) {
      const again = err instanceof RetryLockError || wasDeadlock(err);
      if (again && attempt < MAX_LOCK_RETRIES) continue;
      if (err instanceof RetryLockError) {
        throw new DockConflictError('busy', 'This table just changed; please try again');
      }
      throw err;
    }
  }
  throw new DockConflictError('busy', 'This table just changed; please try again');
}

export function uniqueIds(values: readonly (string | null | undefined)[]): string[] {
  return [...new Set(values.filter((v): v is string => typeof v === 'string' && v.length > 0))];
}

/** Orders tells the kitchen of its own orders. One that is kept here goes there from here. */
export async function sendToKitchen(
  callDock: CallDock,
  order: {
    readonly orderId: string;
    readonly label: string;
    readonly practice: boolean;
    readonly note: string | null;
    readonly lines: readonly PricedLine[];
  },
): Promise<void> {
  const { orderId, label, practice, note, lines } = order;
  const answer = await callDock('kitchen', kitchenCalls).takeTicket({
    changeId: orderId,
    ticketId: orderId,
    orderId,
    label,
    note,
    ...(practice ? { practice } : {}),
    lines: lines.map((line) => toTicketLine(pricedToOrderLine(line))),
  });
  if (!answer.ok && answer.refusal.reason !== 'not_available') {
    throw new DockConflictError(answer.refusal.reason, 'The kitchen could not take this order');
  }
}
