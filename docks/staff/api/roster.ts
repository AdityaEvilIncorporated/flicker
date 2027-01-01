import { randomUUID } from 'node:crypto';
import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { and, asc, eq, gte, isNotNull, lte, or, sql } from 'drizzle-orm';
import * as t from '../db/schema';
import { addDays, overlaps, type Hours } from '../rules';
import { atAllOutlets, lockStaff, mustKnow, peopleHere, refuse, type Act } from './store';

type Shift = typeof t.shifts.$inferSelect;
const s = t.shifts;

/** The plan as it is being made, and what staff see of it. */
export async function shiftsOf(
  tx: Tx,
  { tenantId }: TenantSession,
  { fromDay, toDay, staffId }: { fromDay: string; toDay: string; staffId?: string },
): Promise<Shift[]> {
  return tx
    .select()
    .from(s)
    .where(
      and(
        ...[eq(s.tenantId, tenantId), gte(s.day, fromDay), lte(s.day, toDay)],
        staffId === undefined ? undefined : eq(s.staffId, staffId),
        or(isNotNull(s.fromMinute), isNotNull(s.publishedFrom)),
      ),
    )
    .orderBy(asc(s.day), asc(sql`coalesce(${s.fromMinute}, ${s.publishedFrom})`), asc(s.id));
}

export const planned = ({ day, fromMinute, toMinute }: Shift): Hours | undefined =>
  fromMinute === null || toMinute === null ? undefined : { day, from: fromMinute, to: toMinute };
export const published = ({ day, publishedFrom, publishedTo }: Shift): Hours | undefined =>
  publishedFrom === null || publishedTo === null
    ? undefined
    : { day, from: publishedFrom, to: publishedTo };

/** A plan for a day that is over would change who was late then. */
function notPast(act: Act, day: string): void {
  if (day < businessDate(act.at)) refuse('day_over');
}

async function checkFree(act: Act, staffId: string, hours: Hours, except?: string): Promise<void> {
  const around = { fromDay: addDays(hours.day, -1), toDay: addDays(hours.day, 1), staffId };
  for (const other of await atAllOutlets(act, () => shiftsOf(act.tx, act.session, around))) {
    const theirs = planned(other);
    if (other.id !== except && theirs && overlaps(theirs, hours)) refuse('shifts_overlap');
  }
}

export async function addShift(act: Act, input: Hours & { staffId: string }): Promise<void> {
  const { tx, session, changeId: id } = act;
  const { staffId, day, from, to } = input;
  await lockStaff(act);
  const [there] = await tx
    .select()
    .from(s)
    .where(and(eq(s.tenantId, session.tenantId), eq(s.id, id)));
  if (there) {
    if (there.staffId !== staffId || there.day !== day) refuse('id_used');
    return;
  }
  notPast(act, day);
  await mustKnow(act, [staffId]);
  await checkFree(act, staffId, input);
  await tx
    .insert(s)
    .values({ tenantId: session.tenantId, id, staffId, day, fromMinute: from, toMinute: to });
}

/** `hours` null: not working then after all. */
export async function changeShift(
  act: Act,
  id: string,
  hours: Pick<Hours, 'from' | 'to'> | null,
): Promise<void> {
  const { tx, session } = act;
  await lockStaff(act);
  const isIt = and(eq(s.tenantId, session.tenantId), eq(s.id, id));
  const [shift] = await tx.select().from(s).where(isIt);
  if (shift === undefined) refuse('not_found');
  notPast(act, shift.day);
  if (hours) await checkFree(act, shift.staffId, { day: shift.day, ...hours }, id);
  await tx
    .update(s)
    .set({ fromMinute: hours?.from ?? null, toMinute: hours?.to ?? null })
    .where(isIt);
}

/** Last week's plan for whoever has nothing yet on that day. What is there stays. */
export async function copyWeek(act: Act, monday: string): Promise<number> {
  const { tx, session } = act;
  await lockStaff(act);
  const today = businessDate(act.at);
  const week = (from: string) => ({ fromDay: from, toDay: addDays(from, 6) });
  const taken = new Set(
    (await shiftsOf(tx, session, week(monday)))
      .filter(planned)
      .map((one) => `${one.staffId} ${one.day}`),
  );
  const working = new Set((await peopleHere(tx, session)).filter((p) => p.active).map((p) => p.id));
  let copied = 0;
  for (const one of await shiftsOf(tx, session, week(addDays(monday, -7)))) {
    const day = addDays(one.day, 7);
    const hours = planned(one);
    if (!hours || day < today || !working.has(one.staffId)) continue;
    if (taken.has(`${one.staffId} ${day}`)) continue;
    // One that runs past midnight can meet what is planned for the next morning.
    const around = { fromDay: addDays(day, -1), toDay: addDays(day, 1), staffId: one.staffId };
    const near = (await atAllOutlets(act, () => shiftsOf(tx, session, around))).flatMap(
      (other) => planned(other) ?? [],
    );
    if (near.some((other) => overlaps(other, { ...hours, day }))) continue;
    await tx.insert(s).values({
      ...{ tenantId: session.tenantId, id: randomUUID(), staffId: one.staffId, day },
      ...{ fromMinute: hours.from, toMinute: hours.to },
    });
    copied += 1;
  }
  return copied;
}

/** From now on staff see this week as it is planned. */
export async function publishWeek(act: Act, monday: string): Promise<void> {
  const { tx, session } = act;
  await lockStaff(act);
  const changed = await tx
    .update(s)
    .set({ publishedFrom: sql`${s.fromMinute}`, publishedTo: sql`${s.toMinute}` })
    .where(
      and(
        ...[eq(s.tenantId, session.tenantId), gte(s.day, monday), lte(s.day, addDays(monday, 6))],
        sql`(${s.fromMinute}, ${s.toMinute}) IS DISTINCT FROM (${s.publishedFrom}, ${s.publishedTo})`,
      ),
    )
    .returning({ id: s.id });
  if (changed.length > 0) {
    await act.log({
      ...{ action: 'attendance.roster_published' },
      details: { week: monday, shifts: changed.length },
    });
  }
}
