import { answerCalls } from '@flicker/dock-sdk';
import { shiftsCalls } from '@flicker/schemas';
import { and, asc, between, eq, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { differenceOf } from './changes';
/** What other docks may ask. */
export const shiftsOffer = answerCalls(shiftsCalls)({
    listClosedShifts: {
        staff: 'reports.view',
        async answer({ tx, session }, { fromDay, toDay }) {
            const s = t.shifts;
            const rows = await tx
                .select()
                .from(s)
                .where(and(eq(s.tenantId, session.tenantId), between(s.day, fromDay, toDay)))
                .orderBy(asc(s.closedAt), asc(s.id));
            const shifts = rows.flatMap((row) => row.closedAt === null || row.day === null || row.countedPaise === null
                ? []
                : [
                    {
                        shiftId: row.id,
                        deviceId: row.deviceId,
                        outletId: row.outletId,
                        openedAt: row.openedAt.toISOString(),
                        closedAt: row.closedAt.toISOString(),
                        day: row.day,
                        openedBy: row.openedBy,
                        closedBy: row.closedBy,
                        openingPaise: row.openingPaise,
                        countedPaise: row.countedPaise,
                        expectedPaise: row.expectedPaise,
                        differencePaise: differenceOf(row),
                        reason: row.reason,
                    },
                ]);
            return { ok: true, value: { shifts } };
        },
    },
    listPettyCash: {
        staff: 'reports.view',
        async answer({ tx, session }, { fromDay, toDay }) {
            const { moves: m, shifts: s } = t;
            const rows = await tx
                .select({ move: m, closedAt: s.closedAt })
                .from(m)
                .innerJoin(s, and(eq(s.tenantId, m.tenantId), eq(s.id, m.shiftId)))
                .where(and(eq(m.tenantId, session.tenantId), between(m.day, fromDay, toDay), isNull(m.undoneAt)))
                .orderBy(asc(m.at), asc(m.id));
            const moves = rows.map(({ move, closedAt }) => ({
                moveId: move.id,
                shiftId: move.shiftId,
                kind: move.kind,
                amountPaise: move.amountPaise,
                reason: move.reason,
                staffId: move.staffId,
                at: move.at.toISOString(),
                day: move.day,
                isFinal: closedAt !== null,
            }));
            return { ok: true, value: { moves } };
        },
    },
});
