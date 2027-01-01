import { randomUUID } from 'node:crypto';
import { and, asc, between, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { compare } from '../rules';
import { appsOf } from './deliveries';
import type { PayoutInput } from './input';
import { namesOf, refuse, type Act, type Place } from './store';

const p = t.payouts;
const l = t.payoutLines;
type Payout = typeof p.$inferSelect;

export async function addPayout(act: Act, input: PayoutInput) {
  const { tx, session, changeId: id, staffId: byStaffId } = act;
  const { tenantId } = session;
  const { lines, fromDay, toDay } = input;
  const known = (await appsOf(act)).find((one) => one.toLowerCase() === input.app.toLowerCase());
  const [added] = await tx
    .insert(p)
    .values({ tenantId, id, app: known ?? input.app, fromDay, toDay, byStaffId })
    .onConflictDoNothing()
    .returning({ id: p.id });
  if (added === undefined) {
    const [row] = await tx
      .select()
      .from(p)
      .where(and(eq(p.tenantId, tenantId), eq(p.id, id)));
    const count = await tx.$count(l, and(eq(l.tenantId, tenantId), eq(l.payoutId, id)));
    const same = row?.fromDay === fromDay && row.toDay === toDay && count === lines.length;
    return same ? { id } : refuse('id_used');
  }
  await tx.insert(l).values(
    lines.map(({ number, valuePaise, paidPaise }, position) => ({
      ...{ tenantId, id: randomUUID(), payoutId: id, position },
      ...{ appNumber: number, valuePaise, paidPaise },
    })),
  );
  await act.log({
    ...{ action: 'delivery.payout_added', recordId: id, details: { orders: lines.length } },
  });
  return { id };
}

export async function removePayout(act: Act, id: string) {
  const mine = and(eq(p.tenantId, act.session.tenantId), eq(p.id, id));
  const [row] = await act.tx.select().from(p).where(mine).for('update');
  if (row === undefined) refuse('not_found');
  if (row.removedAt === null) {
    await act.tx.update(p).set({ removedAt: act.at, removedBy: act.staffId }).where(mine);
    await act.log({ action: 'delivery.payout_removed', recordId: id });
  }
  return { id };
}

async function compared(place: Place, payout: Payout) {
  const { tx, session } = place;
  const { tenantId } = session;
  const d = t.deliveries;
  const paid = await tx
    .select({ number: l.appNumber, valuePaise: l.valuePaise, paidPaise: l.paidPaise })
    .from(l)
    .where(and(eq(l.tenantId, tenantId), eq(l.payoutId, payout.id)))
    .orderBy(asc(l.position));
  const logged = await tx
    .select({
      ...{ id: d.id, number: sql<string>`${d.appNumber}`, day: d.day },
      ...{ totalPaise: d.totalPaise, stage: d.stage },
    })
    .from(d)
    .where(
      and(
        ...[eq(d.tenantId, tenantId), sql`lower(${d.app}) = lower(${payout.app})`],
        or(
          between(d.day, payout.fromDay, payout.toDay),
          inArray(
            d.appNumber,
            tx
              .select({ number: l.appNumber })
              .from(l)
              .where(and(eq(l.tenantId, tenantId), eq(l.payoutId, payout.id))),
          ),
        ),
      ),
    )
    .orderBy(asc(d.takenAt), asc(d.id));
  return compare(logged, paid, payout);
}

const view = ({ id, app, fromDay, toDay, createdAt }: Payout) => ({
  ...{ id, app, fromDay, toDay, addedAt: createdAt.toISOString() },
});

/** The newest 50, each held against the log as it is now. */
export async function listPayouts(place: Place) {
  const { tx, session } = place;
  const there = and(eq(p.tenantId, session.tenantId), isNull(p.removedAt));
  const rows = await tx
    .select()
    .from(p)
    .where(there)
    .orderBy(desc(p.toDay), desc(p.createdAt))
    .limit(50);
  const payouts = [];
  for (const row of rows) {
    const { missing, extra, different } = await compared(place, row);
    payouts.push({ ...view(row), toCheck: missing.length + extra.length + different.length });
  }
  return { payouts, total: await tx.$count(p, there), apps: await appsOf(place) };
}

export async function readPayout(place: Place, id: string) {
  const { tx, session } = place;
  const [row] = await tx
    .select()
    .from(p)
    .where(and(eq(p.tenantId, session.tenantId), eq(p.id, id)));
  if (row === undefined) return undefined;
  return {
    ...{ ...view(row), isRemoved: row.removedAt !== null },
    by: (await namesOf(place, [row.byStaffId])).get(row.byStaffId ?? '') ?? null,
    ...(await compared(place, row)),
  };
}
