import { lockSittings } from '@flicker/dock-sdk';
import type { OrderPlace } from '@flicker/schemas';
import { defineSyncKind, SyncHold, type SyncContext } from '@flicker/station/offline/server';
import { readSettings } from '@flicker/station/settings';
import { ordersManifest } from '../manifest';
import { offlineLines, offlineOrder, offlinePaid, offlineStage } from './input';
import { addLines, beginOrder, findSent, markPaid, setStage, type Act } from './orders';
import { hasEnded, Refused } from './store';

/**
 * What a device may save without internet and send later. The record's id is the order's id, or the
 * id of the change. Other docks are not asked here yet (T-051), so the lines keep the price that the device
 * worked out from its copy of the menu, and a table is only known to be free once Tables' message
 * about it has arrived.
 */
const actFor = ({ tx, session, record, staffId, log }: SyncContext): Act => ({
  tx,
  session,
  changeId: record.id,
  at: record.madeAt,
  source: 'staff',
  staffId,
  deviceId: record.deviceId,
  offline: true,
  log,
});

/** What would be refused with internet waits for a manager here. Nothing is thrown away. */
async function orHold<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (err instanceof Refused) {
      const { reason } = err.refusal;
      throw new SyncHold(reason === 'not_found' ? 'missing_record' : reason);
    }
    throw err;
  }
}

/** Its table may have been freed meanwhile. A manager then decides, and can still accept it. */
async function checkTable({ tx, session, accepted }: SyncContext, place: OrderPlace | null) {
  if (place === null) return;
  await lockSittings(tx, session, [place.sittingId]);
  if (!accepted && (await hasEnded(tx, session, place.sittingId))) {
    throw new SyncHold('table_closed');
  }
}

export const ordersSyncKinds = [
  defineSyncKind({
    kind: 'orders.order.add',
    dockId: 'orders',
    permission: 'orders.take',
    body: offlineOrder,
    save: (context, body) =>
      orHold(async () => {
        const act = actFor(context);
        const orderId = context.record.id;
        // Before looking for the order: a copy of it may be on its way in, and its table may be freed
        // right after that.
        if (body.place !== null) {
          await lockSittings(context.tx, context.session, [body.place.sittingId]);
        }
        // The same order may have arrived by another way, such as from the other device.
        if (
          (await findSent(act, {
            orderId,
            channel: body.channel,
            place: body.place,
            phone: body.phone,
            note: body.note,
            draft: false,
            lines: body.lines,
          })) !== undefined
        ) {
          return undefined;
        }
        await checkTable(context, body.place);
        const rules = await readSettings(context.tx, context.session, ordersManifest);
        const { tokenDoubtful } = await beginOrder(
          act,
          { ...body, orderId, draft: false, remindAt: null, accepted: false },
          rules,
        );
        return tokenDoubtful ? { review: 'token_twice' } : undefined;
      }),
  }),
  defineSyncKind({
    kind: 'orders.order.add_lines',
    dockId: 'orders',
    permission: 'orders.take',
    body: offlineLines,
    save: (context, { orderId, lines }) =>
      orHold(async () => {
        await addLines(actFor(context), orderId, lines, async () => lines, {
          allowClosedTable: context.accepted,
        });
        return undefined;
      }),
  }),
  defineSyncKind({
    kind: 'orders.order.mark_paid',
    dockId: 'orders',
    permission: 'payments.collect',
    body: offlinePaid,
    save: (context, body) =>
      orHold(async () => {
        const { review } = await markPaid(actFor(context), {
          orderId: body.orderId,
          seenPaise: body.amountPaise,
        });
        return review !== undefined ? { review } : undefined;
      }),
  }),
  defineSyncKind({
    kind: 'orders.order.set_stage',
    dockId: 'orders',
    permission: 'orders.take',
    body: offlineStage,
    save: (context, body) =>
      orHold(async () => {
        await setStage(actFor(context), body);
        return undefined;
      }),
  }),
];
