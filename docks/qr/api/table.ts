import type { AnswerContext } from '@flicker/dock-sdk';
import { ordersCalls, type CallAnswer, type qrCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { confirmVisit } from '@flicker/station/public';
import { and, eq, inArray, isNull, or } from 'drizzle-orm';
import { dkQrOrders } from '../db/schema';
import { assertVisitSittingOpen } from './cart';
import { phonesAt } from './phones';
import { resolvePlaceForDiner } from './places';

const o = dkQrOrders;
/** As many as a call may name. Nobody eats more. */
const MOST = 500;

/** The orders of the party that the asking phone sits with: sent from phones or taken by a waiter. */
export async function readTable({
  tx,
  session,
  caller,
  callDock,
}: AnswerContext): Promise<CallAnswer<typeof qrCalls.readTable>> {
  if (caller.kind !== 'diner') throw new AppError('FORBIDDEN');
  const { visit } = caller;
  await confirmVisit(tx, visit);
  const resolved = await resolvePlaceForDiner(tx, visit, callDock);
  await assertVisitSittingOpen(tx, visit, callDock, resolved);
  const placeName = resolved.name;
  if (resolved.practice) return { ok: true, value: { placeName, orderIds: [] } };

  const sittingIds =
    resolved.sittingId === null ? [] : [resolved.sittingId, ...resolved.mergedSittingIds];
  const sent = await tx
    .select({ id: o.id })
    .from(o)
    .where(
      and(
        eq(o.tenantId, session.tenantId),
        eq(o.status, 'accepted'),
        or(
          inArray(o.sittingId, sittingIds),
          and(isNull(o.sittingId), eq(o.sentByVisitId, visit.visitId)),
        ),
      ),
    );
  const orderIds = new Set(sent.map((order) => order.id));
  const orders = callDock('orders', ordersCalls);
  for (const sittingId of sittingIds) {
    const answer = await orders.listSittingOrders({ sittingId });
    // Without Orders there is only what came by phone.
    if (!answer.ok) break;
    for (const order of answer.value.orders) orderIds.add(order.orderId);
  }
  return { ok: true, value: { placeName, orderIds: [...orderIds].slice(0, MOST) } };
}

/** An order that a waiter took is not kept here, so Orders says where its party sits. */
export async function listPhones(
  { tx, session, callDock }: AnswerContext,
  { orderIds }: { readonly orderIds: readonly string[] },
): Promise<CallAnswer<typeof qrCalls.listPhones>> {
  const rows = await tx
    .select({ id: o.id, placeId: o.placeId, sittingId: o.sittingId })
    .from(o)
    .where(and(eq(o.tenantId, session.tenantId), inArray(o.id, [...orderIds])));
  const at = rows.map(({ placeId, sittingId }) => ({ placeId, sittingId }));
  const known = new Set(rows.map((row) => row.id));
  const orders = callDock('orders', ordersCalls);
  for (const orderId of orderIds) {
    if (known.has(orderId)) continue;
    const answer = await orders.readOrder({ orderId });
    if (answer.ok && answer.value.place !== null) at.push(answer.value.place);
  }
  const visitIds = await phonesAt(tx, session, {
    placeIds: [...new Set(at.map((place) => place.placeId))],
    sittingIds: [...new Set(at.map((place) => place.sittingId))],
  });
  return { ok: true, value: { visitIds } };
}
