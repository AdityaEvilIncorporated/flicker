import { billingCalls, ordersCalls, qrCalls } from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { paymentsManifest } from '../manifest';
import { bringTogether, lockGroupOf, refresh, type Work } from './store';

/** A bill was made or changed, so what is still to pay on it did too. */
async function lookAgain({ tx, session, event, callDock }: EventHandlerContext): Promise<void> {
  const work: Work = {
    tx,
    session,
    changeId: event.id,
    billing: callDock('billing', billingCalls),
    orders: callDock('orders', ordersCalls),
    qr: callDock('qr', qrCalls),
  };
  const group = await lockGroupOf(work, event.recordId);
  await bringTogether(work, event.recordId, group);
  await refresh(work, group);
  tellScreens(session, paymentsManifest, group.bill?.billId ?? event.recordId);
}

export const paymentsConsumer = defineEventConsumer(paymentsManifest, {
  'billing.bill.issued': lookAgain,
  'billing.bill.changed': lookAgain,
});
