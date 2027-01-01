import { defineSyncKind, SyncHold } from '@flicker/station/offline/server';
import { countBody, roundBody } from '../offline-bodies';
import { saveCount } from './bottles';
import { Refused } from './store';
import { addRound } from './tabs';
async function saveOnce({ tx, session, record, staffId, log }, work) {
    try {
        await work({
            ...{ tx, session, staffId, log, offline: true },
            ...{ changeId: record.id, at: record.madeAt, deviceId: record.deviceId },
        });
        return undefined;
    }
    catch (err) {
        if (err instanceof Refused)
            throw new SyncHold(err.refusal.reason);
        throw err;
    }
}
/** Drinks poured and bottles counted without internet, as of the time at which that was. */
export const barSyncKinds = [
    defineSyncKind({
        ...{ kind: 'bar.round', dockId: 'bar', permission: 'orders.take', body: roundBody },
        // The one thing a manager can accept is a price that changed meanwhile: the guest was told the
        // old one. Hours, dry days and a tab that was paid already stay as they are.
        save: (context, body) => saveOnce(context, (act) => addRound(act, body, context.accepted)),
    }),
    defineSyncKind({
        ...{ kind: 'bar.count', dockId: 'bar', permission: 'menu.manage', body: countBody },
        save: (context, body) => saveOnce(context, (act) => saveCount(act, body)),
    }),
];
