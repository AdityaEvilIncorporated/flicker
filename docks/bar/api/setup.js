import { businessDate } from '@flicker/money';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import * as t from '../db/schema';
import { MOST_DRINKS } from '../rules';
import { drinksOf, lockBar, refuse, sizesOf } from './store';
const same = (a, b) => a.toLowerCase() === b.toLowerCase();
/** A new row each time: bills and old tabs keep what counted for them. */
export async function saveRules(act, input) {
    const { tx, session, changeId, staffId, at } = act;
    await lockBar(act);
    const saved = await tx
        .insert(t.rules)
        .values({ tenantId: session.tenantId, id: changeId, ...input, byStaffId: staffId, at })
        .onConflictDoNothing({ target: [t.rules.tenantId, t.rules.id] })
        .returning({ id: t.rules.id });
    if (saved.length > 0)
        await act.log({ action: 'bar.rules_saved' });
    return { id: changeId };
}
export async function addDryDay(act, { day, name }) {
    const { tx, session, changeId: id, at } = act;
    await lockBar(act);
    const d = t.dryDays;
    const mine = and(eq(d.tenantId, session.tenantId), eq(d.day, day), isNull(d.removedAt));
    const [there] = await tx.select({ id: d.id }).from(d).where(mine);
    if (there?.id === id)
        return { id };
    if (there !== undefined)
        refuse('day_taken');
    if (day < businessDate(at))
        refuse('in_past');
    await tx.insert(d).values({ tenantId: session.tenantId, id, day, name });
    await act.log({ action: 'bar.dry_day_added', recordId: id, details: { day } });
    return { id };
}
export async function removeDryDay(act, id) {
    await lockBar(act);
    const d = t.dryDays;
    const gone = await act.tx
        .update(d)
        .set({ removedAt: act.at })
        .where(and(eq(d.tenantId, act.session.tenantId), eq(d.id, id), isNull(d.removedAt)))
        .returning({ day: d.day });
    if (gone[0]) {
        await act.log({ action: 'bar.dry_day_removed', recordId: id, details: { day: gone[0].day } });
    }
    return { id };
}
/** Adds a drink, or changes one. Tabs keep the name, price and tax with which something was poured. */
export async function saveDrink(act, id, input) {
    const { tx, session, at } = act;
    const { tenantId } = session;
    const { sizes, ...drink } = input;
    const d = t.drinks;
    await lockBar(act);
    const [before] = await drinksOf(act, [id]);
    if (before !== undefined && before.archivedAt !== null)
        refuse('not_found');
    const listed = await drinksOf(act);
    if (listed.some((one) => one.id !== id && same(one.name, drink.name)))
        refuse('name_taken');
    if (before === undefined) {
        if (listed.length >= MOST_DRINKS)
            refuse('too_many');
        await tx.insert(d).values({ tenantId, id, ...drink });
    }
    else {
        // What is in the bottles was counted with the old size.
        const isCounted = before.ml !== 0 || before.closedBottles !== 0;
        if (isCounted && before.bottleMl !== drink.bottleMl)
            refuse('bottles_left');
        await tx
            .update(d)
            .set(drink)
            .where(and(eq(d.tenantId, tenantId), eq(d.id, id)));
    }
    const s = t.sizes;
    const old = (await sizesOf(act)).filter((one) => one.drinkId === id);
    const left = old.filter((one) => !sizes.some((size) => size.id === one.id)).map((one) => one.id);
    if (left.length > 0) {
        await tx
            .update(s)
            .set({ archivedAt: at })
            .where(and(eq(s.tenantId, tenantId), inArray(s.id, left)));
    }
    for (const [position, size] of sizes.entries()) {
        const values = { position, name: size.name, ml: size.ml, pricePaise: size.pricePaise };
        if (old.some((one) => one.id === size.id)) {
            await tx
                .update(s)
                .set(values)
                .where(and(eq(s.tenantId, tenantId), eq(s.id, size.id)));
        }
        else {
            const added = await tx
                .insert(s)
                .values({ tenantId, id: size.id, drinkId: id, ...values })
                .onConflictDoNothing({ target: [s.tenantId, s.id] })
                .returning({ id: s.id });
            if (added.length === 0)
                refuse('id_used');
        }
    }
    await act.log({ action: 'bar.drink_saved', recordId: id });
    return { id };
}
export async function archiveDrink(act, id) {
    await lockBar(act);
    const d = t.drinks;
    const gone = await act.tx
        .update(d)
        .set({ archivedAt: act.at })
        .where(and(eq(d.tenantId, act.session.tenantId), eq(d.id, id), isNull(d.archivedAt)))
        .returning({ id: d.id });
    if (gone.length > 0)
        await act.log({ action: 'bar.drink_archived', recordId: id });
    return { id };
}
