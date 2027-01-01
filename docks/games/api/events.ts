import { billingCalls } from '@flicker/schemas';
import { defineEventConsumer, type EventHandlerContext } from '@flicker/station/events';
import { tellScreens } from '@flicker/station/live';
import { gamesManifest } from '../manifest';
import { lookAgain } from './play';

/** A bill was voided or given back, so what was played for it may not count any more. */
export function createGamesConsumer({
  now = () => new Date(),
}: { readonly now?: () => Date } = {}) {
  return defineEventConsumer(gamesManifest, {
    'billing.bill.changed': async ({ tx, session, event, callDock }: EventHandlerContext) => {
      const act = { tx, session, at: now(), staffId: null, deviceId: null };
      const changed = await lookAgain(act, callDock('billing', billingCalls), event.recordId);
      if (changed) tellScreens(session, gamesManifest, event.recordId);
    },
  });
}
export const gamesConsumer = createGamesConsumer();
