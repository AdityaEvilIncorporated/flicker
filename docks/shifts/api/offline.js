import { paymentsCalls } from '@flicker/schemas';
import { defineSyncKind, SyncHold, } from '@flicker/station/offline/server';
import { closeBody, moveBody, openBody } from '../offline-bodies';
import { closeShift, differenceOf, moveCash, openShift } from './changes';
import { Refused } from './store';
function actOf(context) {
    const { tx, session, record, staffId, allowedBy, callDock, log } = context;
    return {
        ...{ tx, session, staffId },
        changeId: record.id,
        at: record.madeAt,
        deviceId: record.deviceId,
        // A device keeps account of its own drawer only.
        isManager: false,
        offline: true,
        payments: callDock('payments', paymentsCalls),
        async approve({ action }) {
            const who = await allowedBy(action);
            if (who === undefined)
                throw new SyncHold('approval_missing');
            return who === staffId ? null : who;
        },
        // The base adds who approved it.
        log: (activity) => log(activity),
    };
}
/** What was refused waits for a manager. */
async function orHold(work) {
    try {
        const review = await work();
        return review === undefined ? undefined : { review };
    }
    catch (err) {
        if (err instanceof Refused)
            throw new SyncHold(err.refusal.reason);
        throw err;
    }
}
/** The records of one device arrive in the order in which they were made. */
export const shiftsSyncKinds = [
    defineSyncKind({
        kind: 'shifts.shift.open',
        dockId: 'shifts',
        permission: 'shifts.manage',
        body: openBody,
        save: (context, body) => orHold(async () => {
            await openShift(actOf(context), body);
            return undefined;
        }),
    }),
    defineSyncKind({
        kind: 'shifts.cash.move',
        dockId: 'shifts',
        finishes: true,
        permission: 'shifts.manage',
        body: moveBody,
        save: (context, body) => orHold(async () => (await moveCash(actOf(context), { ...body, approvalId: null })).review),
    }),
    defineSyncKind({
        kind: 'shifts.shift.close',
        dockId: 'shifts',
        finishes: true,
        permission: 'shifts.manage',
        body: closeBody,
        save: (context, body) => orHold(async () => {
            const { shift } = await closeShift(actOf(context), body);
            return differenceOf(shift) ? 'cash_differs' : undefined;
        }),
    }),
];
