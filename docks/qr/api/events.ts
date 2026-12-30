import { lockSittings } from '@flicker/dock-sdk';
import { kitchenCalls, tablesCalls, type Sitting } from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { qrManifest } from '../manifest';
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
async function lockParty(context: EventHandlerContext): Promise<Sitting | undefined> {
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
    if (
      sitting === null ||
      (locked.has(sitting.sittingId) && sitting.mergedSittingIds.every((id) => locked.has(id)))
    ) {
      return sitting ?? undefined;
    }
    locked = new Set([event.recordId, sitting.sittingId, ...sitting.mergedSittingIds]);
    await lockSittings(tx, session, [...locked]);
  }
  throw new Error('This party keeps joining others');
}

/** Seated, moved or joined another party. Events about two parties can come in any order. */
async function partyChanged(context: EventHandlerContext, now: Date): Promise<void> {
  const { tx, session, event, callDock } = context;
  const party = await lockParty(context);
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

/** The clock says whether a taken call is still being seen to. Tests pass a pretend one. */
export function createQrEventConsumer({ now = () => new Date() }: { now?: () => Date } = {}) {
  const changed = (context: EventHandlerContext) => partyChanged(context, now());
  return defineEventConsumer(qrManifest, {
    'tables.sitting.started': changed,
    'tables.sitting.moved': changed,
    'tables.sitting.merged': changed,
    'tables.sitting.ended': async (context) => {
      const party = await lockParty(context);
      if (party === undefined || party.endedAt === null) return;
      await closeTableSittingRecords(context.tx, context.session, party, context.event.id);
    },
    'orders.order.lines_added': progressed,
    'orders.order.line_cancelled': progressed,
    'orders.order.cancelled': progressed,
    'orders.order.stage_changed': progressed,
    'orders.order.marked_paid': progressed,
    'kitchen.order.items_changed': progressed,
    'kitchen.order.ready': progressed,
  });
}

export const qrEventConsumer = createQrEventConsumer();
