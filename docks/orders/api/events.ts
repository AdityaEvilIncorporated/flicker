import { kitchenCalls, stageAfterRecall, tablesCalls } from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { ordersManifest } from '../manifest';
import { endSittings, followKitchen, followRecall, movePlace, type Act } from './orders';
import { stageFromKitchen } from './rules';
import { findOrder, lockOrder } from './store';

const actFor = ({ tx, session, event }: EventHandlerContext): Act => ({
  tx,
  session,
  changeId: event.id,
  at: event.sentAt,
  source: 'event',
  staffId: null,
  deviceId: null,
  offline: false,
  log: () => Promise.resolve(),
});

/** The party moved to another table, or joined another party. */
async function followParty(context: EventHandlerContext): Promise<void> {
  const sittingId = context.event.recordId;
  const tables = context.callDock('tables', tablesCalls);
  const answer = await tables.readSitting({ by: { kind: 'sitting', sittingId } });
  if (!answer.ok) {
    if (answer.refusal.reason === 'not_found') return;
    throw new Error(`Tables did not say where a party went: ${answer.refusal.reason}`);
  }
  const { sitting } = answer.value;
  const main = sitting?.tables[0];
  if (sitting == null || main === undefined) return;
  await movePlace(actFor(context), sittingId, {
    kind: 'table',
    placeId: main.tableId,
    name: main.name,
    sittingId: sitting.sittingId,
  });
}

/**
 * Parties that had joined this one leave with it. Messages about two sittings can come in any order,
 * and an order made offline may still name the sitting that joined.
 */
async function partyLeft(context: EventHandlerContext): Promise<void> {
  const sittingId = context.event.recordId;
  const answer = await context
    .callDock('tables', tablesCalls)
    .readSitting({ by: { kind: 'sitting', sittingId } });
  const joined = answer.ok ? (answer.value.sitting?.mergedSittingIds ?? []) : [];
  await endSittings(actFor(context), [sittingId, ...joined]);
}

const spotLeft = (context: EventHandlerContext) =>
  endSittings(actFor(context), [context.event.recordId]);

/**
 * Reads how far the kitchen is, so messages that come twice or late do no harm. Only a message that
 * something was taken back opens an order that is served.
 */
async function readKitchen(context: EventHandlerContext): Promise<void> {
  const { tx, session, event } = context;
  // QR ordering sends the kitchen orders of its own.
  if ((await findOrder(tx, session, event.recordId)) === undefined) return;
  const order = await lockOrder(tx, session, event.recordId);
  const answer = await context
    .callDock('kitchen', kitchenCalls)
    .readItemStates({ orderIds: [event.recordId] });
  if (!answer.ok) throw new Error(`Kitchen did not say how far it is: ${answer.refusal.reason}`);
  const states = new Map(answer.value.items.map((i) => [i.lineId, i.state]));
  const wanted = order.lines.filter((l) => l.cancelled === null).map((l) => states.get(l.lineId));
  // When the cook tapped, also if the device had no internet: it is compared with a waiter's tap.
  const act = { ...actFor(context), at: event.madeAt ?? event.sentAt };
  if (event.type === 'kitchen.order.recalled' && order.handedOverAt !== null) {
    await followRecall(act, order, stageAfterRecall(wanted));
    return;
  }
  const stage = stageFromKitchen(wanted, order.place !== null);
  if (stage !== undefined) await followKitchen(act, order, stage);
}

/** What waits for the guests of an order is on this dock's screens. */
const askedGuests = async ({ session, event }: EventHandlerContext) =>
  tellScreens(session, ordersManifest, event.recordId);

export const ordersEventConsumer = defineEventConsumer(ordersManifest, {
  'tables.sitting.moved': followParty,
  'tables.sitting.merged': followParty,
  'tables.sitting.ended': partyLeft,
  'qr.sitting.ended': spotLeft,
  'qr.order.question_changed': askedGuests,
  'kitchen.order.items_changed': readKitchen,
  'kitchen.order.ready': readKitchen,
  'kitchen.order.recalled': readKitchen,
});
