import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import { AppError } from '@flicker/station';
import { sendEvent } from '@flicker/station/events';
import type { OrderLine } from '@flicker/schemas';
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import {
  dkQrDisputes,
  dkQrOrderChanges,
  dkQrOrders,
  dkQrSittings,
  type QrAskedLine,
  type QrChangeLine,
  type QrChangeStatus,
  type QrHistoryActorKind,
} from '../../db/schema';
import { qrManifest } from '../../manifest';
import { serializeForDiner, serializeOrder, type OrderLineRow, type OrderRow } from '../common';

// Kept apart from the routes, so that orders and places can use it without going round in a circle.

const ch = dkQrOrderChanges;
const d = dkQrDisputes;
export type ChangeRow = typeof dkQrOrderChanges.$inferSelect;
export type DisputeRow = typeof dkQrDisputes.$inferSelect;

function changeForDiner(change: ChangeRow) {
  return {
    changeId: change.id,
    kind: change.kind,
    status: change.status,
    lines: change.lines,
    note: change.note,
    reason: change.reason,
    totalPaise: change.totalPaise,
    proposedAt: change.proposedAt.toISOString(),
    decidedAt: change.decidedAt?.toISOString() ?? null,
  };
}

const changeForStaff = (change: ChangeRow) => ({
  ...changeForDiner(change),
  proposedByStaffId: change.proposedByStaffId,
  /** Who said yes at the table. A phone is nobody by name. */
  decidedByStaffId: change.decidedByKind === 'staff' ? change.decidedById : null,
});

/** What was asked and answered about these orders, oldest first, and what is disputed now. */
async function loadExtras(tx: Tx, session: TenantSession, orderIds: readonly string[]) {
  const ids = [...orderIds];
  const changes =
    ids.length === 0
      ? []
      : await tx
          .select()
          .from(ch)
          // What is queued shows once it is asked.
          .where(
            and(
              eq(ch.tenantId, session.tenantId),
              inArray(ch.orderId, ids),
              ne(ch.status, 'queued'),
            ),
          )
          .orderBy(asc(ch.proposedAt), asc(ch.id));
  const disputes =
    ids.length === 0
      ? []
      : await tx
          .select()
          .from(d)
          .where(and(eq(d.tenantId, session.tenantId), inArray(d.orderId, ids), isNull(d.closedAt)))
          .orderBy(asc(d.openedAt), asc(d.id));
  return {
    changesOf: (orderId: string) => changes.filter((c) => c.orderId === orderId),
    disputesOf: (orderId: string) =>
      disputes
        .filter((x) => x.orderId === orderId)
        .map((x) => ({
          disputeId: x.id,
          lineId: x.lineId,
          lineName: x.lineName,
          openedAt: x.openedAt.toISOString(),
        })),
  };
}

type WithLines = readonly [order: OrderRow, lines: readonly OrderLineRow[]];

export async function showForDiner(tx: Tx, session: TenantSession, orders: readonly WithLines[]) {
  const extras = await loadExtras(
    tx,
    session,
    orders.map(([o]) => o.id),
  );
  return orders.map(([order, lines]) => ({
    ...serializeForDiner(order, lines),
    changes: extras.changesOf(order.id).map(changeForDiner),
    disputes: extras.disputesOf(order.id),
  }));
}

export async function showForStaff(tx: Tx, session: TenantSession, orders: readonly WithLines[]) {
  const extras = await loadExtras(
    tx,
    session,
    orders.map(([o]) => o.id),
  );
  return orders.map(([order, lines]) => ({
    ...serializeOrder(order, lines),
    changes: extras.changesOf(order.id).map(changeForStaff),
    disputes: extras.disputesOf(order.id),
  }));
}

export async function showOneForDiner(
  tx: Tx,
  session: TenantSession,
  order: OrderRow,
  lines: readonly OrderLineRow[],
) {
  const [shown] = await showForDiner(tx, session, [[order, lines]]);
  if (shown === undefined) throw new AppError('INTERNAL_ERROR');
  return shown;
}

export async function showOneForStaff(
  tx: Tx,
  session: TenantSession,
  order: OrderRow,
  lines: readonly OrderLineRow[],
) {
  const [shown] = await showForStaff(tx, session, [[order, lines]]);
  if (shown === undefined) throw new AppError('INTERNAL_ERROR');
  return shown;
}

/** Lets Orders show again what waits for the guests of one of its orders. */
export async function tellQuestion(
  tx: Tx,
  session: TenantSession,
  order: Pick<OrderRow, 'id' | 'storage'>,
  changeId: string,
  what: 'asked' | 'answered',
): Promise<void> {
  if (order.storage !== 'orders_dock') return;
  await sendEvent(tx, session, qrManifest, {
    type: 'qr.order.question_changed',
    recordId: order.id,
    // Asking and answering are two events about one change.
    changeId: what === 'asked' ? changeId : randomUUID(),
  });
}

/** The one question the diner has not answered. Lock the order first: then nobody else answers it. */
export async function findWaitingChange(
  tx: Tx,
  session: TenantSession,
  orderId: string,
): Promise<ChangeRow | undefined> {
  const [row] = await tx
    .select()
    .from(ch)
    .where(
      and(eq(ch.tenantId, session.tenantId), eq(ch.orderId, orderId), eq(ch.status, 'waiting')),
    );
  return row;
}

const PENDING = ['queued', 'waiting'] as const;
export const isPending = ({ status }: ChangeRow) => status === 'queued' || status === 'waiting';

/** A line as Orders takes it. One from this dock's own screens has no course. */
export function toOrderLine(line: QrChangeLine | QrAskedLine): OrderLine {
  const copy = { course: null, hold: false, ...line };
  Reflect.deleteProperty(copy, 'variantId');
  Reflect.deleteProperty(copy, 'chosenChoices');
  return copy;
}

/** Asks the guests the next thing, if nothing waits for them now. Lock the order first. */
export async function askNext(tx: Tx, session: TenantSession, orderId: string): Promise<void> {
  if ((await findWaitingChange(tx, session, orderId)) !== undefined) return;
  const [next] = await tx
    .select({ id: ch.id })
    .from(ch)
    .where(and(eq(ch.tenantId, session.tenantId), eq(ch.orderId, orderId), eq(ch.status, 'queued')))
    .orderBy(asc(ch.proposedAt), asc(ch.id))
    .limit(1);
  if (next === undefined) return;
  await tx
    .update(ch)
    .set({ status: 'waiting' })
    .where(and(eq(ch.tenantId, session.tenantId), eq(ch.id, next.id)));
}

export async function setDecided(
  tx: Tx,
  session: TenantSession,
  changeId: string,
  status: Exclude<QrChangeStatus, 'queued' | 'waiting'>,
  by: { readonly kind: QrHistoryActorKind; readonly id: string | null },
): Promise<void> {
  await tx
    .update(ch)
    .set({ status, decidedByKind: by.kind, decidedById: by.id, decidedAt: new Date() })
    .where(
      and(eq(ch.tenantId, session.tenantId), eq(ch.id, changeId), inArray(ch.status, PENDING)),
    );
}

/** The orders are over, so what staff asked about them needs no answer any more. */
export async function closeWaitingChanges(
  tx: Tx,
  session: TenantSession,
  orderIds: readonly string[],
): Promise<void> {
  if (orderIds.length === 0) return;
  await tx
    .update(ch)
    .set({ status: 'closed', decidedByKind: 'system', decidedAt: new Date() })
    .where(
      and(
        eq(ch.tenantId, session.tenantId),
        inArray(ch.orderId, [...orderIds]),
        inArray(ch.status, PENDING),
      ),
    );
}

/** What diners say they did not order, at parties that are still here. */
export async function openDisputes(tx: Tx, session: TenantSession) {
  const o = dkQrOrders;
  const s = dkQrSittings;
  return tx
    .select({
      id: d.id,
      orderId: d.orderId,
      lineName: d.lineName,
      openedAt: d.openedAt,
      placeId: o.placeId,
      placeName: o.placeName,
    })
    .from(d)
    .innerJoin(o, and(eq(o.tenantId, d.tenantId), eq(o.id, d.orderId)))
    .leftJoin(s, and(eq(s.tenantId, o.tenantId), eq(s.id, o.sittingId)))
    .where(
      and(
        eq(d.tenantId, session.tenantId),
        isNull(d.closedAt),
        inArray(o.status, ['waiting', 'accepted']),
        ne(o.stage, 'cancelled'),
        isNull(s.endedAt),
      ),
    )
    .orderBy(asc(d.openedAt), asc(d.id))
    .limit(200);
}
