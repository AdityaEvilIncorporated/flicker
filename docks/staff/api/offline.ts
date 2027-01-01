import { defineSyncKind, SyncHold, type SyncKind } from '@flicker/station/offline/server';
import { checkBody } from '../offline-bodies';
import { check } from './entries';
import { Refused } from './store';

/** Checking in and out without internet. What cannot be so waits for a manager. */
export const staffSyncKinds: SyncKind[] = [
  defineSyncKind({
    kind: 'staff.check',
    dockId: 'staff',
    // Checking out ends a stay. Checking in while it is read-only is refused below.
    finishes: true,
    permission: 'any_role',
    body: checkBody,
    async save({ tx, session, record, staffId, mayBegin, log }, body) {
      try {
        await check(
          {
            ...{ tx, session, staffId, mayBegin, log, offline: true },
            ...{ changeId: record.id, at: record.madeAt, deviceId: record.deviceId },
          },
          body,
        );
        return undefined;
      } catch (err) {
        if (err instanceof Refused) throw new SyncHold(err.refusal.reason);
        throw err;
      }
    },
  }),
];
