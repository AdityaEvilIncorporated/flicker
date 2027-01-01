import { and, asc, eq } from 'drizzle-orm';
import * as t from '../db/schema';
import { differenceOf } from './changes';
import { drawerSums, shouldBe } from './ledger';
import { namesOf } from './store';
const iso = (at) => at.toISOString();
/** One line of a list. */
export const toRow = (shift) => ({
    id: shift.id,
    deviceId: shift.deviceId,
    deviceName: shift.deviceName,
    openedBy: shift.openedBy,
    openedAt: iso(shift.openedAt),
    closedBy: shift.closedBy,
    closedAt: shift.closedAt && iso(shift.closedAt),
    countedPaise: shift.countedPaise,
    differencePaise: differenceOf(shift),
    reason: shift.reason,
});
/**
 * A shift with all that happened in its drawer. While it is open, `sums` is only for those who may see
 * reports: whoever counts the drawer must not know what should be in it (blind close).
 */
export async function viewOf(tx, session, shift, seesSums) {
    const { tenantId } = session;
    const { moves: m, handovers: h } = t;
    const moves = await tx
        .select()
        .from(m)
        .where(and(eq(m.tenantId, tenantId), eq(m.shiftId, shift.id)))
        .orderBy(asc(m.at), asc(m.createdAt));
    const handovers = await tx
        .select()
        .from(h)
        .where(and(eq(h.tenantId, tenantId), eq(h.shiftId, shift.id)))
        .orderBy(asc(h.at), asc(h.createdAt));
    const now = await drawerSums(tx, session, shift.id);
    const nowExpected = shouldBe(shift.openingPaise, now);
    const isClosed = shift.closedAt !== null;
    const counted = {
        cashPaise: shift.cashPaise ?? 0,
        handedPaise: shift.handedPaise ?? 0,
        paidPaise: shift.paidPaise ?? 0,
        addedPaise: shift.addedPaise ?? 0,
        safePaise: shift.safePaise ?? 0,
    };
    return {
        ...toRow(shift),
        openingPaise: shift.openingPaise,
        salesPaise: shift.salesPaise,
        sums: isClosed
            ? { ...counted, expectedPaise: shift.expectedPaise }
            : seesSums
                ? { ...now, expectedPaise: nowExpected }
                : null,
        /** What the server heard of after the count, such as a payment from a device without internet. */
        latePaise: isClosed ? nowExpected - shouldBe(shift.openingPaise, counted) : 0,
        moves: moves.map((one) => ({
            id: one.id,
            kind: one.kind,
            amountPaise: one.amountPaise,
            reason: one.reason,
            staffId: one.staffId,
            approvedBy: one.approvedBy,
            at: iso(one.at),
            isUndone: one.undoneAt !== null,
        })),
        handovers: handovers.map((one) => ({
            id: one.id,
            fromStaffId: one.fromStaffId,
            expectedPaise: one.expectedPaise,
            countedPaise: one.countedPaise,
            reason: one.reason,
            staffId: one.staffId,
            at: iso(one.at),
            isUndone: one.undoneAt !== null,
        })),
        people: await namesOf(tx, session, [
            ...[shift.openedBy, shift.closedBy],
            ...moves.flatMap((one) => [one.staffId, one.approvedBy]),
            ...handovers.flatMap((one) => [one.staffId, one.fromStaffId]),
        ]),
    };
}
