import { lockSittings } from '@flicker/dock-sdk';
import { tablesCalls, type OrderPlace } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { defineSyncKind, SyncHold, type SyncContext } from '@flicker/station/offline/server';
import { readSettings } from '@flicker/station/settings';
import { ordersManifest } from '../manifest';
import { offlineLines, offlineOrder, offlinePaid, offlineStage } from './input';
import {
  addLines,
  beginOrder,
  confirmPlace,
  findSent,
  markPaid,
  setStage,
  type Act,
} from './orders';
import { Refused, refuse } from './store';

/**
 * What a device may save without internet and send later. The record's id is the order's id, or the
 * id of the change. Tables is asked where the party is now. Menu is not asked yet (T-051), so the
 * lines keep the price that the device worked out from its copy of the menu.
 */
type OfflineAct = Act & { readonly tables: NonNullable<Act['tables']> };
const actFor = ({ tx, session, record, staffId, log, callDock }: SyncContext): OfflineAct => ({
  tx,
  session,
  changeId: record.id,
  at: record.madeAt,
  source: 'staff',
  staffId,
  deviceId: record.deviceId,
  offline: true,
  tables: callDock('tables', tablesCalls),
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

/**
 * Where the party is now. The device could not tell Tables about a party that it seated itself, so
 * that happens here, as with internet. If others were seated there meanwhile, the order joins theirs
 * and staff are told to look. If the table was freed, a manager decides, and can still accept it.
 */
async function seat(
  act: OfflineAct,
  place: OrderPlace,
  accepted: boolean,
): Promise<{ place: OrderPlace; taken: boolean }> {
  if (place.kind === 'table') {
    const { sittingId, placeId: tableId } = place;
    const known = await act.tables.readSitting({ by: { kind: 'sitting', sittingId } });
    if (!known.ok && known.refusal.reason === 'not_found') {
      const opened = await act.tables.openSitting({ changeId: act.changeId, sittingId, tableId });
      if (opened.ok) {
        const { sitting } = opened.value;
        const main = sitting.tables[0];
        if (main === undefined) refuse('table_closed');
        const there = { placeId: main.tableId, name: main.name, sittingId: sitting.sittingId };
        return {
          place: await confirmPlace(act, { kind: 'table', ...there }),
          taken: sitting.sittingId !== sittingId,
        };
      }
      const { reason } = opened.refusal;
      if (reason === 'not_allowed') throw new AppError('FORBIDDEN');
      if (accepted) return { place, taken: false };
      // Without Tables there is nobody to tell. The order keeps its table.
      if (reason !== 'not_available') refuse(reason === 'not_found' ? 'table_not_found' : reason);
    }
  }
  return { place: await confirmPlace(act, place, { allowClosedTable: accepted }), taken: false };
}

export const ordersSyncKinds = [
  defineSyncKind({
    kind: 'orders.order.add',
    dockId: 'orders',
    permission: 'orders.take',
    seenBy: 'kitchen.tickets',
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
        const seated =
          body.place === null ? undefined : await seat(act, body.place, context.accepted);
        const rules = await readSettings(context.tx, context.session, ordersManifest);
        const { tokenDoubtful } = await beginOrder(
          act,
          {
            ...body,
            place: seated?.place ?? null,
            orderId,
            draft: false,
            remindAt: null,
            accepted: false,
          },
          rules,
        );
        if (seated?.taken === true) return { review: 'table_taken' };
        return tokenDoubtful ? { review: 'token_twice' } : undefined;
      }),
  }),
  defineSyncKind({
    kind: 'orders.order.add_lines',
    dockId: 'orders',
    permission: 'orders.take',
    seenBy: 'kitchen.tickets',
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
    finishes: true,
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
    finishes: true,
    body: offlineStage,
    save: (context, body) =>
      orHold(async () => {
        await setStage(actFor(context), body);
        return undefined;
      }),
  }),
];
