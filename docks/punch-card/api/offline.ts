import { billingCalls, ordersCalls, tablesCalls } from '@flicker/schemas';
import { AppError } from '@flicker/station';
import { defineSyncKind, SyncHold, type SyncKind } from '@flicker/station/offline/server';
import { offlineStamp } from '../offline-bodies';
import { giveStamp } from './stamps';
import { Refused } from './store';
import { noPasses, type WalletPasses } from './wallet/passes';

/**
 * What a device may save without internet: a stamp, and nothing else. A reward is not here on purpose,
 * because only the server knows whether it was used. The record's id is the stamp's, so a stamp that
 * went both ways, or twice, is there once.
 *
 * A manager may accept what the restaurant's own rules refuse. A second stamp for the same thing, an
 * order that is not there and a practice order stay held whoever accepts.
 */
export function createPunchCardSyncKinds({
  now = () => new Date(),
  passes = noPasses,
}: { readonly now?: () => Date; readonly passes?: WalletPasses } = {}): readonly SyncKind[] {
  return [
    defineSyncKind({
      kind: 'punch-card.stamp.give',
      dockId: 'punch-card',
      permission: 'customers.use',
      body: offlineStamp,
      async save({ tx, session, record, staffId, accepted, log, callDock }, body) {
        const act = {
          tx,
          session,
          at: record.madeAt,
          now: now(),
          offline: true,
          staffId,
          deviceId: record.deviceId,
          log,
        };
        const others = {
          orders: callDock('orders', ordersCalls),
          billing: callDock('billing', billingCalls),
          tables: callDock('tables', tablesCalls),
        };
        try {
          const { cardId } = await giveStamp(act, record.id, body, { ...others, accepted });
          // It waits a moment, until this is saved.
          passes.changed(session, cardId);
        } catch (err) {
          if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
          // No such card, or its customer was deleted.
          if (err instanceof AppError && err.code === 'NOT_FOUND') {
            throw new SyncHold('missing_record');
          }
          throw err;
        }
        return undefined;
      },
    }),
  ];
}

export const punchCardSyncKinds = createPunchCardSyncKinds();
