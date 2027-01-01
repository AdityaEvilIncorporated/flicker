import { billingCalls, ordersCalls, qrCalls } from '@flicker/schemas';
import { defineSyncKind, SyncHold } from '@flicker/station/offline/server';
import { offlinePayment } from '../offline-bodies';
import { takePayment } from './changes';
import { Refused } from './store';

/** Money that was taken without internet is always kept. Its record id is the payment's id. */
export const paymentsSyncKinds = [
  defineSyncKind({
    kind: 'payments.payment.take',
    dockId: 'payments',
    finishes: true,
    permission: 'payments.collect',
    body: offlinePayment,
    async save({ tx, session, record, staffId, log, callDock }, body) {
      try {
        const { review } = await takePayment(
          {
            tx,
            session,
            changeId: record.id,
            at: record.madeAt,
            staffId,
            deviceId: record.deviceId,
            offline: true,
            billing: callDock('billing', billingCalls),
            orders: callDock('orders', ordersCalls),
            qr: callDock('qr', qrCalls),
            // The base adds who approved it.
            log: (activity) => log(activity),
          },
          body,
        );
        return review === undefined ? undefined : { review };
      } catch (err) {
        if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
        throw err;
      }
    },
  }),
];
