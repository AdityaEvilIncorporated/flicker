import type { TenantSession, Tx } from '@flicker/db';
import { ordersCalls, qrCalls, type KeptOrder } from '@flicker/schemas';
import {
  defineEventConsumer,
  type CallDock,
  type EventHandlerContext,
} from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { and, eq, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { tablesManifest } from '../manifest';
import { loadTables } from './floor';
import { sittingsOf } from './live';
import { partyAt } from './parties';
import { goesOnAs, loadParties } from './store';

// An order that is served and paid is no longer listed as open. These remember that a party paid, so
// that its tile says "Paid" and not "Seated".

const o = t.orders;
type EventHandler = (context: EventHandlerContext) => Promise<void>;

async function remember(
  tx: Tx,
  session: TenantSession,
  order: { readonly orderId: string; readonly sittingId: string; readonly paid: boolean },
): Promise<void> {
  const sittingId = await goesOnAs(tx, session, order.sittingId);
  // A room or outdoor place: its sittings belong to QR ordering.
  if (sittingId === undefined) return;
  await tx
    .insert(o)
    .values({
      tenantId: session.tenantId,
      id: order.orderId,
      sittingId,
      paidAt: order.paid ? sql`now()` : null,
    })
    .onConflictDoUpdate({
      target: [o.tenantId, o.id],
      set: { paidAt: sql`coalesce(${o.paidAt}, excluded.paid_at)` },
    });
  tellScreens(session, tablesManifest, sittingId);
}

/** QR ordering cannot be asked for one order, so this looks through what is open there. */
async function findKept(
  tx: Tx,
  session: TenantSession,
  callDock: CallDock,
  orderId: string,
): Promise<KeptOrder | undefined> {
  const qr = callDock('qr', qrCalls);
  const sittings = (await loadParties(tx, session, 'here_now')).flatMap(sittingsOf);
  const places = (await loadTables(tx, session, 'with_practice')).map((x) => x.id);
  for (let i = 0; i < Math.max(sittings.length, places.length); i += 500) {
    const answer = await qr.listOpen({
      sittingIds: sittings.slice(i, i + 500),
      placeIds: places.slice(i, i + 500),
    });
    if (!answer.ok) throw new Error(`QR ordering did not answer: ${answer.refusal.reason}`);
    const found = answer.value.keptOrders.find((k) => k.orderId === orderId);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * The floor shows what Orders and QR ordering know, and a screen hears only its own dock. So a change
 * over there is passed on: nothing is saved, open floor screens just ask again.
 */
const lookAgain: EventHandler = async ({ session, event }) => {
  tellScreens(session, tablesManifest, event.recordId);
};

export const tablesConsumer = defineEventConsumer(tablesManifest, {
  'orders.order.accepted': lookAgain,
  'orders.order.lines_added': lookAgain,
  'orders.order.line_cancelled': lookAgain,
  'orders.order.cancelled': lookAgain,
  'orders.order.stage_changed': lookAgain,
  'orders.order.moved': lookAgain,
  'qr.order.sent': lookAgain,
  'qr.order.rejected': lookAgain,
  'qr.order.withdrawn': lookAgain,
  'qr.order.stage_changed': lookAgain,

  'orders.order.marked_paid': async ({ tx, session, event, callDock }) => {
    const answer = await callDock('orders', ordersCalls).readOrder({ orderId: event.recordId });
    if (!answer.ok) {
      if (answer.refusal.reason === 'not_found') return;
      throw new Error(`Orders did not answer: ${answer.refusal.reason}`);
    }
    const { orderId, place, markedPaid } = answer.value;
    if (place?.kind !== 'table' || !markedPaid) return;
    await remember(tx, session, { orderId, sittingId: place.sittingId, paid: true });
  },

  /** Only orders that QR ordering keeps itself. The others arrive from Orders. */
  'qr.order.accepted': async ({ tx, session, event, callDock }) => {
    const kept = await findKept(tx, session, callDock, event.recordId);
    if (kept === undefined) return;
    const sittingId = kept.sittingId ?? (await partyAt(tx, session, kept.placeId));
    if (sittingId === undefined) return;
    await remember(tx, session, { orderId: kept.orderId, sittingId, paid: kept.markedPaid });
  },

  'qr.order.marked_paid': async ({ tx, session, event }) => {
    const [known] = await tx
      .select({ sittingId: o.sittingId })
      .from(o)
      .where(and(eq(o.tenantId, session.tenantId), eq(o.id, event.recordId)));
    if (known === undefined) return;
    await remember(tx, session, { orderId: event.recordId, ...known, paid: true });
  },

  'qr.call.opened': lookAgain,
  'qr.call.taken': lookAgain,
  'qr.call.closed': lookAgain,
});
