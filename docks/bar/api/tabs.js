import { and, asc, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { billOf, taxClassOf } from '../calc';
import * as t from '../db/schema';
import { MOST_LINES, sellingAt } from '../rules';
import { pourLines, putBack } from './bottles';
import { drinksOf, dryDaysFrom, lockBar, namesOf, refuse, rulesAt, } from './store';
const [b, l] = [t.tabs, t.lines];
export async function findTab({ tx, session }, id) {
    const [tab] = await tx
        .select()
        .from(b)
        .where(and(eq(b.tenantId, session.tenantId), eq(b.id, id)));
    return tab;
}
/** The bill that counts. */
export async function billOfTab({ tx, session }, tabId) {
    const i = t.bills;
    const [bill] = await tx
        .select()
        .from(i)
        .where(and(eq(i.tenantId, session.tenantId), eq(i.tabId, tabId), isNull(i.voidedAt)));
    return bill;
}
export const linesOf = ({ tx, session }, tabIds) => tabIds.length === 0
    ? Promise.resolve([])
    : tx
        .select()
        .from(l)
        .where(and(eq(l.tenantId, session.tenantId), inArray(l.tabId, [...tabIds])))
        .orderBy(asc(l.at), asc(l.roundId), asc(l.position));
/** A tab to which something can still be done. */
export async function openTab(act, id) {
    const tab = await findTab(act, id);
    if (tab === undefined)
        return refuse('not_found');
    if (tab.closedAt !== null)
        refuse('tab_closed');
    if ((await billOfTab(act, id)) !== undefined)
        refuse('tab_billed');
    return tab;
}
/**
 * Pours drinks onto a tab, and opens it with the first ones. Nobody can sell outside the owner's
 * hours or on a dry day, not even a manager. `acceptedPrices`: a manager saw that a device without
 * internet sold at a price that had changed, and accepted it.
 */
export async function addRound(act, { tabId, opens, lines }, acceptedPrices = false) {
    await lockBar(act);
    const { tx, session, changeId, at, staffId, deviceId } = act;
    const { tenantId } = session;
    const before = await tx
        .select()
        .from(l)
        .where(and(eq(l.tenantId, tenantId), eq(l.roundId, changeId)));
    if (before.length > 0) {
        const isSame = before.length === lines.length &&
            lines.every((one) => {
                const was = before.find((line) => line.id === one.id);
                return (was?.tabId === tabId &&
                    was.sizeId === one.sizeId &&
                    was.count === one.count &&
                    was.unitPaise === one.unitPaise);
            });
        return isSame ? { tabId } : refuse('id_used');
    }
    const rules = await rulesAt(act, at);
    if (rules === undefined)
        return refuse('rules_not_set');
    const selling = sellingAt(rules.hours, await dryDaysFrom(act, at), at);
    if (!selling.open)
        refuse(selling.why);
    const sizes = await tx
        .select()
        .from(t.sizes)
        .where(and(eq(t.sizes.tenantId, tenantId), inArray(t.sizes.id, lines.map((one) => one.sizeId))));
    const drinks = await drinksOf(act, [...new Set(sizes.map((one) => one.drinkId))]);
    const poured = lines.map((line, position) => {
        const size = sizes.find((one) => one.id === line.sizeId);
        const drink = drinks.find((one) => one.id === size?.drinkId);
        if (size === undefined || drink === undefined)
            return refuse('drink_gone');
        // What was poured without internet was poured, also if it left the list meanwhile.
        const isGone = size.archivedAt !== null || drink.archivedAt !== null;
        if (isGone && !act.offline)
            refuse('drink_gone');
        if (size.pricePaise !== line.unitPaise && !acceptedPrices)
            refuse('price_changed');
        return {
            ...{ tenantId, id: line.id, tabId, roundId: changeId, position },
            ...{ drinkId: drink.id, sizeId: size.id, name: drink.name, sizeName: size.name },
            ...{ ml: size.ml, count: line.count, unitPaise: line.unitPaise, at },
            taxClass: taxClassOf(drink.taxBp, rules.taxInside),
            ...{ byStaffId: staffId, deviceId, madeOffline: act.offline },
        };
    });
    if ((await findTab(act, tabId)) === undefined) {
        if (opens === null)
            return refuse('not_found');
        await tx.insert(b).values({
            ...{ tenantId, id: tabId, label: opens.label, tableName: opens.tableName },
            ...{ ageCheckedAt: at, ageCheckedBy: staffId, legalAge: rules.legalAge },
            ...{ openedBy: staffId, openedAt: at },
        });
        await act.log({ action: 'bar.tab_opened', recordId: tabId });
    }
    else {
        await openTab(act, tabId);
        const there = (await linesOf(act, [tabId])).filter((one) => one.removedAt === null).length;
        if (there + lines.length > MOST_LINES)
            refuse('tab_full');
    }
    const saved = await tx
        .insert(l)
        .values(poured)
        .onConflictDoNothing({ target: [l.tenantId, l.id] })
        .returning({ id: l.id });
    if (saved.length !== poured.length)
        refuse('id_used');
    await pourLines(act, poured);
    return { tabId };
}
export async function renameTab(act, id, name) {
    await lockBar(act);
    const tab = await findTab(act, id);
    if (tab === undefined)
        return refuse('not_found');
    if (tab.closedAt !== null)
        refuse('tab_closed');
    await act.tx
        .update(b)
        .set(name)
        .where(and(eq(b.tenantId, act.session.tenantId), eq(b.id, id)));
    return { tabId: id };
}
/** Takes a drink off a tab. It stays in the records with the reason, and goes back to its bottle. */
export async function removeLine(act, approve, id, { reason, approvalId }) {
    await lockBar(act);
    const { tx, session, at, staffId } = act;
    const where = and(eq(l.tenantId, session.tenantId), eq(l.id, id));
    const [line] = await tx.select().from(l).where(where);
    if (line === undefined)
        return refuse('not_found');
    // Whoever asks again after an answer got lost has what they wanted.
    if (line.removedAt !== null)
        return { tabId: line.tabId };
    await openTab(act, line.tabId);
    const amountPaise = line.unitPaise * line.count;
    const about = { action: 'orders.cancel_accepted', recordId: id, amountPaise };
    const approvedBy = await approve({ approvalId, ...about });
    await tx
        .update(l)
        .set({
        ...{ removedAt: at, removedBy: staffId, removedReason: reason },
        removedApprovedBy: approvedBy,
    })
        .where(where);
    await putBack(act, id);
    await act.log({
        ...{ action: 'bar.drink_removed', recordId: id, amountPaise },
        ...(approvedBy === null ? {} : { approvedBy }),
    });
    return { tabId: line.tabId };
}
/** Ends a tab, and with it whatever staff called the guest. */
export async function endTab(act, id) {
    await act.tx
        .update(b)
        .set({ closedAt: act.at, label: null })
        .where(and(eq(b.tenantId, act.session.tenantId), eq(b.id, id)));
}
/** A tab with nothing on it, opened by mistake or after everything was taken off. */
export async function closeEmpty(act, id) {
    await lockBar(act);
    const tab = await findTab(act, id);
    if (tab === undefined)
        return refuse('not_found');
    if (tab.closedAt !== null)
        return { tabId: id };
    await openTab(act, id);
    if ((await linesOf(act, [id])).some((one) => one.removedAt === null))
        refuse('tab_not_empty');
    await endTab(act, id);
    return { tabId: id };
}
/** Every open tab with what is on it, the oldest first. */
export async function openTabs(place) {
    const { tx, session } = place;
    const tabs = await tx
        .select()
        .from(b)
        .where(and(eq(b.tenantId, session.tenantId), isNull(b.closedAt)))
        .orderBy(asc(b.openedAt), asc(b.id));
    return viewTabs(place, tabs);
}
export async function viewTabs(place, tabs) {
    const { tx, session } = place;
    const ids = tabs.map((one) => one.id);
    const lines = await linesOf(place, ids);
    const i = t.bills;
    const bills = ids.length === 0
        ? []
        : await tx
            .select({ id: i.id, tabId: i.tabId, number: i.number, totalPaise: i.totalPaise })
            .from(i)
            .where(and(eq(i.tenantId, session.tenantId), inArray(i.tabId, ids), isNull(i.voidedAt)));
    const nameOf = await namesOf(place, [
        ...tabs.flatMap((one) => [one.openedBy, one.ageCheckedBy]),
        ...lines.flatMap((one) => [one.byStaffId, one.removedBy]),
    ]);
    return tabs.map((tab) => {
        const mine = lines.filter((one) => one.tabId === tab.id);
        const bill = bills.find((one) => one.tabId === tab.id);
        return {
            ...{ id: tab.id, label: tab.label, tableName: tab.tableName },
            ...{ openedAt: tab.openedAt.toISOString(), openedBy: nameOf(tab.openedBy) },
            age: {
                ...{ at: tab.ageCheckedAt.toISOString(), by: nameOf(tab.ageCheckedBy) },
                legalAge: tab.legalAge,
            },
            lines: mine.map((one) => ({
                ...{ id: one.id, name: one.name, sizeName: one.sizeName, count: one.count },
                ...{ unitPaise: one.unitPaise, taxClass: one.taxClass },
                ...{ at: one.at.toISOString(), by: nameOf(one.byStaffId) },
                removed: one.removedAt === null
                    ? null
                    : { reason: one.removedReason ?? '', by: nameOf(one.removedBy) },
            })),
            totalPaise: billOf(mine.filter((one) => one.removedAt === null)).totalPaise,
            bill: bill ? { id: bill.id, number: bill.number, totalPaise: bill.totalPaise } : null,
        };
    });
}
/** Open tabs for the question before the feature is switched off, the newest first. */
export async function openItemsOf({ tx, session }, most) {
    const open = and(eq(b.tenantId, session.tenantId), isNull(b.closedAt));
    const found = await tx
        .select({
        id: b.id,
        name: sql `coalesce(${b.label}, ${b.tableName}, 'Tab')`,
    })
        .from(b)
        .where(open)
        .orderBy(desc(b.openedAt))
        .limit(most);
    return { found, total: await tx.$count(b, open) };
}
