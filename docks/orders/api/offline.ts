import { lockSittings } from '@flicker/dock-sdk';
import {
  menuCalls,
  qrCalls,
  tablesCalls,
  type Channel,
  type OrderLine,
  type OrderPlace,
} from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { defineSyncKind, SyncHold, type SyncContext } from '@flicker/station/offline/server';
import { readSettings } from '@flicker/station/settings';
import { ordersManifest } from '../manifest';
import type { OfflineOrder } from '../offline-bodies';
import { offlineCancel, offlineLines, offlineOrder, offlinePaid, offlineStage } from './input';
import {
  addLines,
  beginOrder,
  cancelSeen,
  confirmPlace,
  findSent,
  markPaid,
  setStage,
  type Act,
  type PlaceNow,
} from './orders';
import { Refused, refuse, type Order } from './store';

/**
 * What a device may save without internet and send later. The record's id is the order's id, or the
 * id of the change. Tables is asked where the party is now. Lines keep the price that the device
 * worked out, because that is what the guest was told. Menu says whether it was the right one.
 */
type OfflineAct = Act & { readonly tables: NonNullable<Act['tables']> };
const actFor = ({
  tx,
  session,
  record,
  staffId,
  docks,
  log,
  callDock,
}: SyncContext): OfflineAct => ({
  tx,
  session,
  changeId: record.id,
  at: record.madeAt,
  source: 'staff',
  staffId,
  deviceId: record.deviceId,
  offline: true,
  tables: callDock('tables', tablesCalls),
  guests: callDock('qr', qrCalls),
  qrIsOn: docks['qr'] === true,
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
): Promise<{ place: PlaceNow; taken: boolean }> {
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
      // The table is gone. Nobody sits there who could pay with it.
      if (accepted) return { place: { ...place, left: true }, taken: false };
      // Without Tables there is nobody to tell. The order keeps its table.
      if (reason !== 'not_available') refuse(reason === 'not_found' ? 'table_not_found' : reason);
    }
  }
  return { place: await confirmPlace(act, place, { allowClosedTable: accepted }), taken: false };
}

/** Of several things to look at, staff are told the one that matters most for the money. */
const FIRST = ['table_taken', 'price_changed', 'price_unchecked', 'sold_out', 'token_twice'];
const firstOf = (reasons: readonly (string | undefined)[]) => {
  const review = FIRST.find((r) => reasons.includes(r));
  return review === undefined ? undefined : { review };
};

/**
 * The same rules for prices as with internet. With a menu, a typed price needs somebody who may give
 * one, or it waits for a manager. A price that is no longer the menu's, or an item that was sold out,
 * is saved and shown: the guest was told so, and the food may be made already.
 */
async function checkPrices(
  { docks, accepted, allowedBy, callDock }: SyncContext,
  channel: Channel,
  { lines, picked }: Pick<OfflineOrder, 'lines' | 'picked'>,
): Promise<string | undefined> {
  if (docks['menu'] !== true) return undefined;
  const isTyped = (l: OrderLine) => l.itemId === null;
  if (lines.some(isTyped) && !accepted && (await allowedBy('prices.override')) === undefined) {
    throw new SyncHold('approval_missing');
  }
  const items = lines.flatMap(({ lineId, itemId, amount, note }) => {
    if (itemId === null) return [];
    const { variantId = null, choices = [] } = picked.find((p) => p.lineId === lineId) ?? {};
    return [{ lineId, itemId, variantId, choices, amount, note }];
  });
  if (items.length === 0) return undefined;
  const agreed = lines.flatMap(({ lineId, itemId, linePaise, taxClass }) =>
    itemId === null || taxClass === null ? [] : [{ lineId, linePaise, taxClass }],
  );
  const answer = await callDock('menu', menuCalls).priceItems({ channel, items, agreed });
  if (answer.ok) return agreed.length === items.length ? undefined : 'price_unchecked';
  const { refusal } = answer;
  if (refusal.reason === 'not_available') return undefined;
  if (refusal.reason !== 'items_refused') return 'price_unchecked';
  const found = new Set(refusal.problems.map((p) => p.problem));
  if (found.has('price_changed')) return 'price_changed';
  // Breakfast that arrives at lunch is no news: Menu knows only what is on now.
  if (found.has('not_on_menu') || found.has('bad_choice')) return 'price_unchecked';
  return found.has('sold_out') ? 'sold_out' : undefined;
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
        const price = await checkPrices(context, body.channel, body);
        const seated =
          body.place === null ? undefined : await seat(act, body.place, context.accepted);
        const rules = await readSettings(context.tx, context.session, ordersManifest);
        const { channel, phone, note, token, lines } = body;
        const { repeat, tokenDoubtful } = await beginOrder(
          act,
          {
            ...{ channel, phone, note, token, lines },
            place: seated?.place ?? null,
            practice: body.practice === true,
            orderId,
            draft: false,
            remindAt: null,
            accepted: false,
          },
          rules,
        );
        if (repeat) return undefined;
        const taken = seated?.taken === true;
        return firstOf([
          taken ? 'table_taken' : undefined,
          price,
          tokenDoubtful ? 'token_twice' : undefined,
        ]);
      }),
  }),
  defineSyncKind({
    kind: 'orders.order.add_lines',
    dockId: 'orders',
    permission: 'orders.take',
    seenBy: 'kitchen.tickets',
    body: offlineLines,
    save: (context, { orderId, lines, picked }) =>
      orHold(async () => {
        let price: string | undefined;
        const makeLines = async ({ row }: Order) => {
          price = await checkPrices(context, row.channel, { lines, picked });
          return lines;
        };
        await addLines(actFor(context), orderId, lines, makeLines, {
          accepted: context.accepted,
          picked,
        });
        return firstOf([price]);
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
          ...(body.method === undefined ? {} : { method: body.method }),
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
  defineSyncKind({
    kind: 'orders.order.cancel',
    dockId: 'orders',
    permission: 'orders.take',
    seenBy: 'kitchen.tickets',
    finishes: true,
    body: offlineCancel,
    save: (context, body) =>
      orHold(async () => {
        // Whether it needs a manager depends on how far the order is now, not on what the device saw.
        const { review } = await cancelSeen(actFor(context), body, async () => {
          const who = await context.allowedBy('orders.cancel_accepted');
          if (who === undefined) throw new SyncHold('approval_missing');
          return who === context.staffId ? undefined : who;
        });
        return review !== undefined ? { review } : undefined;
      }),
  }),
];
