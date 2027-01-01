import { data } from '@flicker/db';
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { businessDate } from '@flicker/money';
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
/** Changes in a restaurant's bar take turns, so that two tills cannot bill one tab or number twice. */
export const lockBar = ({ tx, session }) => tx.execute(sql `SELECT pg_advisory_xact_lock(hashtextextended(${`bar:${session.tenantId}`}, 0))`);
/** What the owner typed last, or what counted at that moment. Undefined until there is something. */
export async function rulesAt({ tx, session }, at) {
    const r = t.rules;
    const mine = eq(r.tenantId, session.tenantId);
    const newest = (where = mine) => tx.select().from(r).where(where).orderBy(desc(r.createdAt)).limit(1);
    const [then] = at === undefined ? [] : await newest(and(mine, lte(r.at, at)));
    return then ?? (await newest())[0];
}
/** The dry days from that day on. */
export const dryDaysFrom = ({ tx, session }, from) => {
    const d = t.dryDays;
    return tx
        .select({ id: d.id, day: d.day, name: d.name })
        .from(d)
        .where(and(...[eq(d.tenantId, session.tenantId), isNull(d.removedAt)], gte(d.day, businessDate(from))))
        .orderBy(asc(d.day));
};
/** These drinks, or all that are on the list. */
export const drinksOf = ({ tx, session }, ids) => {
    const d = t.drinks;
    return tx
        .select()
        .from(d)
        .where(and(eq(d.tenantId, session.tenantId), ids === undefined ? isNull(d.archivedAt) : inArray(d.id, [...ids])))
        .orderBy(asc(sql `lower(${d.name})`), asc(d.id));
};
export const sizesOf = ({ tx, session }) => {
    const s = t.sizes;
    return tx
        .select()
        .from(s)
        .where(and(eq(s.tenantId, session.tenantId), isNull(s.archivedAt)))
        .orderBy(asc(s.position));
};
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
