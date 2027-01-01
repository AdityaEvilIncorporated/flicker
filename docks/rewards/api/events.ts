import { billingCalls, paymentsCalls } from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { rewardsManifest } from '../manifest';
import { followCredit } from './credit';
import { lookAgain } from './visits';

/** A bill was made, paid, or changed, so the points of its guest may change too. */
export function createRewardsConsumer({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}) {
  async function handle({ tx, session, event, callDock, mayBegin }: EventHandlerContext) {
    const act = { tx, session, at: now(), staffId: null, deviceId: null };
    const others = {
      billing: callDock('billing', billingCalls),
      payments: callDock('payments', paymentsCalls),
    };
    const done = await lookAgain(act, others, event.recordId, mayBegin);
    const changed = new Set(await followCredit(act, others, event.recordId));
    if (done !== undefined) changed.add(done.memberId);
    for (const memberId of changed) tellScreens(session, rewardsManifest, memberId);
  }
  return defineEventConsumer(rewardsManifest, {
    'billing.bill.issued': handle,
    'billing.bill.changed': handle,
    'payments.bill.paid': handle,
  });
}
export const rewardsConsumer = createRewardsConsumer();
