import { data } from '@flicker/db';
import { and, eq, inArray, sql } from 'drizzle-orm';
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
/** Changes of a restaurant's customer accounts take turns, so that no limit is passed by two at once. */
export const lockAccounts = ({ tx, session }) => tx.execute(sql `SELECT pg_advisory_xact_lock(hashtextextended(${`accounts:${session.tenantId}`}, 0))`);
export function spanOf(month) {
    const [year = 0, number = 0] = month.split('-').map(Number);
    const last = new Date(Date.UTC(year, number, 0)).getUTCDate();
    return { fromDay: `${month}-01`, toDay: `${month}-${last}` };
}
/** The names of those who did something, also of those who left. */
export async function namesOf({ tx, session }, ids) {
    const wanted = [...new Set(ids.filter((id) => id !== null))];
    const s = data.staff;
    const rows = wanted.length === 0
        ? []
        : await tx
            .select({ id: s.id, name: s.name })
            .from(s)
            .where(and(eq(s.tenantId, session.tenantId), inArray(s.id, wanted)));
    const names = new Map(rows.map((one) => [one.id, one.name]));
    return (id) => (id === null ? null : (names.get(id) ?? null));
}
