import type { TenantSession, Tx } from '@flicker/db';
import { businessDate } from '@flicker/money';
import { readSettings } from '@flicker/station/settings';
import { and, eq, gte, isNull, lte } from 'drizzle-orm';
import * as t from '../db/schema';
import { staffManifest } from '../manifest';
import { addDays, LONGEST_STAY_MS, minutesOf, momentOf } from '../rules';
import { currentEntry, entriesOf, isPoint, openEntries, type Entry } from './entries';
import { published, shiftsOf } from './roster';
import { people, type Person } from './store';

export const entryView = (entry: Entry) => ({
  id: entry.id,
  staffId: entry.staffId,
  day: entry.day,
  inAt: entry.inAt.toISOString(),
  outAt: entry.outAt?.toISOString() ?? null,
  isRemoved: entry.removedAt !== null,
});
export type EntryView = ReturnType<typeof entryView>;

const named = ({ id, name, role }: Person) => ({ staffId: id, name, role });

/** Who is in the restaurant now, who should be, and who comes later. */
export async function whoIsHere(tx: Tx, session: TenantSession, at: Date) {
  const today = businessDate(at);
  const { lateMinutes } = await readSettings(tx, session, staffManifest);
  const grace = Math.min(Math.max(0, lateMinutes), 240) * 60_000;
  const known = new Map((await people(tx, session)).map((p) => [p.id, p]));
  const open = await openEntries(tx, session);
  const isNow = (entry: Entry) => at.getTime() - entry.inAt.getTime() < LONGEST_STAY_MS;
  const around = await entriesOf(tx, session, { fromDay: addDays(today, -1), toDay: today });
  const here = open.filter(isNow);
  const hereIds = new Set(here.map((one) => one.staffId));
  const row = (staffId: string) => {
    const person = known.get(staffId);
    return person ? named(person) : { staffId, name: 'Somebody', role: 'waiter' as const };
  };

  const [late, later, absent] = [[], [], []] as { staffId: string; from: string; to: string }[][];
  for (const shift of await shiftsOf(tx, session, { fromDay: addDays(today, -1), toDay: today })) {
    const hours = published(shift);
    if (!hours || !known.get(shift.staffId)?.active) continue;
    const [from, to] = [momentOf(hours.day, hours.from), momentOf(hours.day, hours.to)];
    // Yesterday's count only while they last.
    if (hours.day !== today && to <= at) continue;
    // Whoever came at any time of it came. Early by an hour or two is usual.
    const came = around.some(
      (one) =>
        one.staffId === shift.staffId &&
        one.inAt < to &&
        (one.outAt ?? at).getTime() > from.getTime() - 2 * 3_600_000,
    );
    if (came || hereIds.has(shift.staffId)) continue;
    const entry = { staffId: shift.staffId, from: from.toISOString(), to: to.toISOString() };
    if (to <= at) absent?.push(entry);
    else if (from.getTime() + grace < at.getTime()) late?.push(entry);
    else later?.push(entry);
  }
  const withName = <T extends { staffId: string }>(list: readonly T[] = []) =>
    list.map((one) => ({ ...one, ...row(one.staffId) }));
  return {
    here: withName(here.map(entryView)),
    late: withName(late),
    later: withName(later),
    absent: withName(absent),
    left: withName(around.filter((one) => one.day === today && one.outAt !== null).map(entryView)),
    forgot: withName(open.filter((one) => !isNow(one)).map(entryView)),
  };
}

/** What somebody sees of themselves. */
export async function mine(
  tx: Tx,
  session: TenantSession,
  { staffId, deviceId }: { staffId: string; deviceId: string },
  at: Date,
) {
  const { tenantId } = session;
  const today = businessDate(at);
  const firstDay = `${today.slice(0, 7)}-01`;
  const current = await currentEntry(tx, session, staffId, at);
  const month = await entriesOf(tx, session, { fromDay: firstDay, toDay: today, staffId });
  const coming = { fromDay: addDays(today, -1), toDay: addDays(today, 13), staffId };
  const shifts = (await shiftsOf(tx, session, coming)).flatMap((one) => published(one) ?? []);
  const { tips, tipShares } = t;
  const shares = await tx
    .select({ paise: tipShares.amountPaise })
    .from(tipShares)
    .innerJoin(tips, and(eq(tips.tenantId, tipShares.tenantId), eq(tips.id, tipShares.tipId)))
    .where(
      and(
        ...[eq(tipShares.tenantId, tenantId), eq(tipShares.staffId, staffId)],
        ...[isNull(tips.replacedAt), gte(tips.day, firstDay), lte(tips.day, today)],
      ),
    );
  return {
    today,
    current: current ? entryView(current) : null,
    /** This device stands in the restaurant, so nothing has to be scanned. */
    isPoint: await isPoint(tx, session, deviceId),
    shifts: shifts.filter((one) => momentOf(one.day, one.to) > at),
    month: {
      minutes: month.reduce((sum, one) => sum + minutesOf(one.inAt, one.outAt), 0),
      tipsPaise: shares.reduce((sum, one) => sum + one.paise, 0),
    },
  };
}
