import { data } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import * as t from '../db/schema';
export class Refused extends Error {
    refusal;
    constructor(refusal) {
        super('The change was refused');
        this.name = 'Refused';
        this.refusal = refusal;
    }
}
export function refuse(reason, details = {}) {
    throw new Refused({ reason, ...details });
}
export const indiaDay = (at) => businessDate(at);
/** Whoever changes the cash of a restaurant takes turns. Undefined before the first shift. */
export async function lockAccount({ tx, session }) {
    const a = t.accounts;
    const [found] = await tx
        .select({
        countingSince: a.countingSince,
        // To the microsecond, as Postgres keeps it.
        readUntil: sql `to_char(${a.readUntil} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
    })
        .from(a)
        .where(eq(a.tenantId, session.tenantId))
        .for('update');
    return found;
}
export async function findShift(tx, { tenantId }, id) {
    const s = t.shifts;
    const [found] = await tx
        .select()
        .from(s)
        .where(and(eq(s.tenantId, tenantId), eq(s.id, id)));
    return found;
}
export async function openShiftAt(tx, { tenantId }, deviceId) {
    const s = t.shifts;
    const [found] = await tx
        .select()
        .from(s)
        .where(and(eq(s.tenantId, tenantId), eq(s.deviceId, deviceId), isNull(s.closedAt)));
    return found;
}
/** The newest closed shift, of one counter or of all. */
export async function lastClosed(tx, { tenantId }, deviceId) {
    const s = t.shifts;
    const [found] = await tx
        .select()
        .from(s)
        .where(and(eq(s.tenantId, tenantId), sql `${s.closedAt} IS NOT NULL`, deviceId === undefined ? undefined : eq(s.deviceId, deviceId)))
        .orderBy(desc(s.closedAt))
        .limit(1);
    return found;
}
export async function findDevice(tx, { tenantId }, deviceId) {
    const d = data.devices;
    const [found] = await tx
        .select({ name: d.name, outletId: d.outletId })
        .from(d)
        .where(and(eq(d.tenantId, tenantId), eq(d.id, deviceId)));
    return found;
}
export async function namesOf(tx, { tenantId }, ids) {
    const wanted = [...new Set(ids.filter((id) => id !== null))];
    if (wanted.length === 0)
        return {};
    const s = data.staff;
    const people = await tx
        .select({ id: s.id, name: s.name })
        .from(s)
        .where(and(eq(s.tenantId, tenantId), inArray(s.id, wanted)));
    return Object.fromEntries(people.map((p) => [p.id, p.name]));
}
