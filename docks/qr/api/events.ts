import { lockSittings } from '@flicker/dock-sdk';
import {
  isOpenOrder,
  kitchenCalls,
  ordersCalls,
  stageAfterRecall,
  tablesCalls,
  type Sitting,
} from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { tellScreens, tellVisits } from '@flicker/station/live';
import { openVisits } from '@flicker/station/public';
import { and, eq, max } from 'drizzle-orm';
import { dkQrOrderHistory, dkQrOrders, dkQrSittings } from '../db/schema';
import { qrManifest } from '../manifest';
import { MENU_NOTICE } from '../menu-notice';
import { FINISHED } from './changes/changes';
import { closeWaitingChanges, findWaitingChange } from './changes/store';
import { appendHistory, loadOrderLines, tellOrder } from './common';
import {
  attachUnseated,
  closeTableSittingRecords,
  followMovedParty,
  mergeTableSittingRecords,
} from './places';
import { tellPhones, tellPhonesOfOrder } from './phones';

const TRIES = 5;

/**
 * The party an event is about, locked and as it is now, which may be later than the event. After a
 * merge that is the party it became part of. Undefined if Tables does not know it.
 */
async function lockParty(
  context: EventHandlerContext,
  { andNext = false } = {},
): Promise<{ readonly party: Sitting; readonly next: Sitting[] } | undefined> {
  const { tx, session, event } = context;
  const tables = context.callDock('tables', tablesCalls);
  // Read first, so that every sitting is locked in one call: in the same order as everyone else.
  let locked = new Set<string>();
  for (let i = 0; i < TRIES; i++) {
    const answer = await tables.readSitting({ by: { kind: 'sitting', sittingId: event.recordId } });
    if (!answer.ok) {
      if (answer.refusal.reason === 'not_found') return undefined;
      throw new Error(`Tables did not say where a party is: ${answer.refusal.reason}`);
    }
    const { sitting } = answer.value;
    if (sitting === null) return undefined;
    const next = andNext ? await nextAt(context, sitting) : [];
    const all = [sitting, ...next].flatMap((s) => [s.sittingId, ...s.mergedSittingIds]);
    if (all.every((id) => locked.has(id))) return { party: sitting, next };
    locked = new Set([...locked, event.recordId, ...all]);
    await lockSittings(tx, session, [...locked]);
  }
  throw new Error('This party keeps joining others');
}

/**
 * The parties at the tables that this one has left. Theirs may be known before we hear of the end:
 * messages about two parties come in any order.
 */
async function nextAt(context: EventHandlerContext, left: Sitting): Promise<Sitting[]> {
  const tables = context.callDock('tables', tablesCalls);
  const next = new Map<string, Sitting>();
  for (const { tableId } of left.tables) {
    const answer = await tables.readSitting({ by: { kind: 'table', tableId } });
    if (!answer.ok && answer.refusal.reason !== 'not_found') {
      throw new Error(`Tables did not say who sits there: ${answer.refusal.reason}`);
    }
    const sitting = answer.ok ? answer.value.sitting : null;
    if (sitting !== null && sitting.endedAt === null) next.set(sitting.sittingId, sitting);
  }
  return [...next.values()];
}

/** Seated, moved or joined another party. Events about two parties can come in any order. */
async function partyChanged(context: EventHandlerContext, now: Date): Promise<void> {
  const { tx, session, event, callDock } = context;
  const party = (await lockParty(context))?.party;
  if (party === undefined) return;
  if (party.sittingId !== event.recordId) {
    await mergeTableSittingRecords(tx, session, event.recordId, party, now);
  }
  if (party.endedAt !== null) return;
  await attachUnseated(tx, session, callDock, party, event.id, now);
  const moved = await followMovedParty(tx, session, party);
  if (moved !== undefined && moved.orderIds.length > 0) {
    // With Orders on, the kitchen follows them by itself. Without a kitchen, nobody has to know.
    const { label, orderIds } = moved;
    const answer = await callDock('kitchen', kitchenCalls).renameOrders({
      changeId: event.id,
      orderIds: [...orderIds],
      label,
    });
    if (!answer.ok && answer.refusal.reason !== 'not_available') {
      throw new Error(`The kitchen did not take the new table: ${answer.refusal.reason}`);
    }
  }
  // Their cart may have moved or been joined, with or without an order.
  await tellPhones(tx, session, party.sittingId, {
    placeIds: party.tables.map((t) => t.tableId),
    sittingIds: [party.sittingId, ...party.mergedSittingIds],
  });
}

/** Orders or the kitchen moved one of our orders on: the party's phones look again. */
async function progressed({ tx, session, event }: EventHandlerContext): Promise<void> {
  await tellPhonesOfOrder(tx, session, event.recordId);
}

/**
 * A cook took back what was called served. An order that is kept here goes on, as one in Orders does:
 * not if somebody handed it over after that, and never once it is paid or the party has left.
 */
async function recalled(context: EventHandlerContext): Promise<void> {
  const { tx, session, event, callDock } = context;
  const orderId = event.recordId;
  const [order] = await tx
    .select()
    .from(dkQrOrders)
    .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId)))
    .for('update');
  const handedOver = order?.stage === 'served' || order?.stage === 'collected';
  if (order?.storage !== 'kept' || !handedOver || !isOpenOrder(order)) return progressed(context);
  if (order.sittingId !== null) {
    const [party] = await tx
      .select({ endedAt: dkQrSittings.endedAt })
      .from(dkQrSittings)
      .where(
        and(eq(dkQrSittings.tenantId, session.tenantId), eq(dkQrSittings.id, order.sittingId)),
      );
    if (party !== undefined && party.endedAt !== null) return;
  }
  const [last] = await tx
    .select({ at: max(dkQrOrderHistory.at) })
    .from(dkQrOrderHistory)
    .where(
      and(
        eq(dkQrOrderHistory.tenantId, session.tenantId),
        eq(dkQrOrderHistory.orderId, orderId),
        eq(dkQrOrderHistory.action, 'stage_changed'),
      ),
    );
  if (last?.at != null && last.at > (event.madeAt ?? event.sentAt)) return;
  const answer = await callDock('kitchen', kitchenCalls).readItemStates({ orderIds: [orderId] });
  if (!answer.ok) throw new Error(`Kitchen did not say how far it is: ${answer.refusal.reason}`);
  const states = new Map(answer.value.items.map((i) => [i.lineId, i.state]));
  const lines = await loadOrderLines(tx, session, orderId);
  const wanted = lines.filter((l) => l.cancelledAt === null).map((l) => states.get(l.id));
  const stage = stageAfterRecall(wanted);
  if (stage === undefined) return;
  const [updated] = await tx
    .update(dkQrOrders)
    .set({ stage, revision: order.revision + 1, updatedAt: new Date() })
    .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId)))
    .returning();
  if (updated === undefined) throw new Error('The order that was just read is not there');
  await appendHistory(tx, session, {
    ...{ orderId, action: 'stage_changed', actorKind: 'system', actorId: null },
    ...{ order: updated, lines },
  });
  await tellOrder(tx, session, 'qr.order.stage_changed', orderId, event.id);
}

/** Sold out, back, or another price: every open phone here loads the menu again. */
async function menuChanged({ tx, session }: EventHandlerContext): Promise<void> {
  tellVisits(session, qrManifest, MENU_NOTICE, await openVisits(tx, session));
}

/** The same, and once nothing more can go on the order, what staff asked about it needs no answer. */
async function maybeFinished(context: EventHandlerContext): Promise<void> {
  const { tx, session, event, callDock } = context;
  const orderId = event.recordId;
  // Locked first: whoever asks or answers right now is done before we look.
  const [order] = await tx
    .select({ storage: dkQrOrders.storage })
    .from(dkQrOrders)
    .where(and(eq(dkQrOrders.tenantId, session.tenantId), eq(dkQrOrders.id, orderId)))
    .for('update');
  if (order?.storage === 'orders_dock' && (await findWaitingChange(tx, session, orderId))) {
    const held = await callDock('orders', ordersCalls).readOrder({ orderId });
    if (!held.ok) throw new Error(`Orders did not say how it is: ${held.refusal.reason}`);
    if (FINISHED.has(held.value.stage) || held.value.markedPaid) {
      await closeWaitingChanges(tx, session, [orderId]);
      tellScreens(session, qrManifest, orderId);
    }
  }
  await progressed(context);
}

/** The clock says whether a taken call is still being seen to. Tests pass a pretend one. */
export function createQrEventConsumer({ now = () => new Date() }: { now?: () => Date } = {}) {
  const changed = (context: EventHandlerContext) => partyChanged(context, now());
  return defineEventConsumer(qrManifest, {
    'tables.sitting.started': changed,
    'tables.sitting.moved': changed,
    'tables.sitting.merged': changed,
    'tables.sitting.ended': async (context) => {
      const found = await lockParty(context, { andNext: true });
      if (found === undefined || found.party.endedAt === null) return;
      const { tx, session, callDock, event } = context;
      await closeTableSittingRecords(tx, session, found.party, event.id);
      // What was put with the party that had left goes to the one that sits there now.
      for (const next of found.next) {
        await attachUnseated(tx, session, callDock, next, event.id, now());
      }
    },
    'orders.order.lines_added': progressed,
    'orders.order.line_cancelled': progressed,
    'orders.order.cancelled': maybeFinished,
    'orders.order.stage_changed': maybeFinished,
    'orders.order.marked_paid': maybeFinished,
    'kitchen.order.items_changed': progressed,
    'kitchen.order.ready': progressed,
    'kitchen.order.recalled': recalled,
    'menu.item.changed': menuChanged,
    'menu.item.sold_out': menuChanged,
    'menu.item.back': menuChanged,
    'menu.category.changed': menuChanged,
  });
}

export const qrEventConsumer = createQrEventConsumer();
