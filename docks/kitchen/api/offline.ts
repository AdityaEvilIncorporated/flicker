import { ordersCalls, printingCalls, type OrderView } from '@flicker/schemas';
import type { Permission } from '@flicker/station/staff';
import { defineSyncKind, SyncHold, type SyncContext } from '@flicker/station/offline/server';
import {
  offlineCook,
  offlineCourse,
  offlineServe,
  offlineTicket,
  offlineTold,
  type CookState,
  type OfflineServe,
} from '../offline-bodies';
import { endedLines, followOrder, isClosed } from './from-orders';
import { changeFromDevice, Refused, type Work } from './store';
import { hasLines, moveFromDevice, setCourse, toldFromDevice, typeTicket } from './tickets';

/**
 * What a device may save without internet and send later. The rules are those of the routes, except
 * that food which was made or carried out stays so: a late record never takes the cooking back.
 */

/** Whoever carries food out, or takes orders, and the kitchen itself. */
const COOK_OR_WAITER: readonly Permission[] = ['kitchen.status', 'orders.take'];

export function createKitchenSyncKinds(now: () => Date = () => new Date()) {
  /** When the person tapped, unless their clock is ahead. */
  const workOf = ({ tx, session, record, staffId, callDock }: SyncContext): Work => ({
    tx,
    session,
    changeId: record.id,
    staffId,
    printing: callDock('printing', printingCalls),
    now: new Date(Math.min(record.madeAt.getTime(), now().getTime())),
  });

  async function readOrder({ callDock }: SyncContext, orderId: string) {
    const answer = await callDock('orders', ordersCalls).readOrder({ orderId });
    return answer.ok ? answer.value : undefined;
  }

  /**
   * Saves it once. The device had the order by QR, and Orders' message about it may still be on its
   * way: `order` is what Orders has, so that the kitchen has it before the change. Read before the
   * kitchen is locked.
   */
  async function saveOnce<T>(
    context: SyncContext,
    action: string,
    body: object,
    order: OrderView | undefined,
    change: (work: Work) => Promise<T>,
  ): Promise<T | undefined> {
    const work = workOf(context);
    try {
      return await changeFromDevice(work, action, body, async () => {
        if (order !== undefined)
          await followOrder({ ...work, now: now() }, order, {
            cooking: true,
            mayBegin: context.mayBegin,
          });
        return change(work);
      });
    } catch (err) {
      if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
      throw err;
    }
  }

  async function move(
    context: SyncContext,
    { orderId, items }: OfflineServe,
    to: CookState,
  ): Promise<{ review: string } | undefined> {
    const lineIds = [...new Set(items.map((i) => i.lineId))];
    const known = await hasLines(workOf(context), lineIds);
    const takesBack = to !== 'served' && items.some((i) => i.from === 'served');
    const found = known && !takesBack ? undefined : await readOrder(context, orderId);
    const order = known ? undefined : found;
    const body = { orderId, to, items };
    // Whoever handed it over after this tap knew more than the cook did.
    const handedOver = found?.handedOverAt;
    if (
      takesBack &&
      !context.accepted &&
      handedOver !== undefined &&
      new Date(handedOver) > context.record.madeAt
    ) {
      throw new SyncHold('moved_by_someone');
    }
    const ended = new Set(endedLines(order).map((l) => l.lineId));
    const acceptedAt = context.accepted ? now() : undefined;
    const answer = await saveOnce(context, 'move_items', body, order, async (work) => {
      const done = await moveFromDevice(work, { ...body, ended }, acceptedAt);
      if ('refused' in done) throw new SyncHold(done.refused);
      return done;
    });
    if (answer?.cancelled === true) return { review: 'cancelled_meanwhile' };
    return answer?.recalled === true && isClosed(found) ? { review: 'order_closed' } : undefined;
  }

  return [
    defineSyncKind({
      kind: 'kitchen.ticket.add',
      dockId: 'kitchen',
      permission: COOK_OR_WAITER,
      body: offlineTicket,
      async save(context, body) {
        await saveOnce(context, 'type_ticket', body, undefined, async (work) => {
          const done = await typeTicket(work, { id: context.record.id, offline: true, ...body });
          if ('refused' in done) {
            throw new SyncHold(done.refused === 'not_found' ? 'missing_record' : done.refused);
          }
        });
        return undefined;
      },
    }),

    defineSyncKind({
      kind: 'kitchen.items.cook',
      dockId: 'kitchen',
      finishes: true,
      permission: 'kitchen.status',
      body: offlineCook,
      seenBy: COOK_OR_WAITER,
      save: (context, { to, ...body }) => move(context, body, to),
    }),

    defineSyncKind({
      kind: 'kitchen.items.serve',
      dockId: 'kitchen',
      finishes: true,
      permission: COOK_OR_WAITER,
      body: offlineServe,
      save: (context, body) => move(context, body, 'served'),
    }),

    defineSyncKind({
      kind: 'kitchen.course.start',
      dockId: 'kitchen',
      finishes: true,
      permission: COOK_OR_WAITER,
      body: offlineCourse,
      async save(context, body) {
        const { orderId, course } = body;
        const order = await readOrder(context, orderId);
        await saveOnce(context, 'release_course', body, order, async (work) => {
          const done = await setCourse(work, { orderId, course, held: false });
          // Nothing to start when it was handed over or cancelled before the kitchen got it.
          if ('refused' in done && !endedLines(order).some((l) => l.course === course)) {
            throw new SyncHold('missing_record');
          }
        });
        return undefined;
      },
    }),

    defineSyncKind({
      kind: 'kitchen.order.told',
      dockId: 'kitchen',
      finishes: true,
      permission: COOK_OR_WAITER,
      body: offlineTold,
      async save(context, body) {
        const { orderId, ticketIds, lineIds } = body;
        const known = lineIds.length === 0 || (await hasLines(workOf(context), lineIds));
        const order = known ? undefined : await readOrder(context, orderId);
        await saveOnce(context, 'tell_kitchen', body, order, async (work) => {
          const ended = new Set(endedLines(order).map((l) => l.lineId));
          const left = lineIds.filter((l) => !ended.has(l));
          if (left.length > 0 && !(await hasLines(work, left))) {
            throw new SyncHold('missing_record');
          }
          await toldFromDevice(work, orderId, { ticketIds, lineIds });
        });
        return undefined;
      },
    }),
  ];
}

/** Pass them to the server beside the dock. */
export const kitchenSyncKinds = createKitchenSyncKinds();
