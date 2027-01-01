import { data, type TenantSession, type Tx } from '@flicker/db';
import { and, count, eq, gte, inArray, isNull, lt, max, sql } from 'drizzle-orm';
import type { Missing, Span } from '../figures';

/** A device that was silent for so long may have no internet. */
const QUIET_MS = 15 * 60_000;
const DAY_MS = 86_400_000;
/** Kinds that stand for something in a report. */
const COUNTED = ['orders.%', 'billing.%', 'payments.%', 'shifts.%'];

/** Midnight in India, before this day. */
const startOf = (day: string) => new Date(`${day}T00:00:00+05:30`);

/**
 * What the figures of these days may lack. A device counts while it was last heard from on one of these
 * days and before they ended: whatever it did after that without internet is still on it. Once it is
 * back, the server has heard from it later than that, and it is no longer named.
 */
export async function findMissing(
  tx: Tx,
  { tenantId }: TenantSession,
  { fromDay, toDay }: Span,
  now: Date,
): Promise<Missing> {
  const { devices: d, staffSessions: s, syncRecords: r } = data;
  const from = startOf(fromDay);
  const end = new Date(startOf(toDay).getTime() + DAY_MS);
  const quietBefore = new Date(Math.min(end.getTime(), now.getTime() - QUIET_MS));
  const silent = await tx
    .select({ name: d.name, lastSeenAt: max(s.lastSeenAt) })
    .from(d)
    .innerJoin(s, and(eq(s.tenantId, d.tenantId), eq(s.deviceId, d.id)))
    .where(and(eq(d.tenantId, tenantId), isNull(d.revokedAt)))
    .groupBy(d.id, d.name)
    .having(and(gte(max(s.lastSeenAt), from), lt(max(s.lastSeenAt), quietBefore)))
    .orderBy(d.name);
  const [held] = await tx
    .select({ count: count() })
    .from(r)
    .where(
      and(
        eq(r.tenantId, tenantId),
        inArray(r.status, ['held']),
        gte(r.madeAt, from),
        lt(r.madeAt, end),
        sql`${r.kind} LIKE ANY (ARRAY[${sql.join(
          COUNTED.map((kind) => sql`${kind}`),
          sql`, `,
        )}])`,
      ),
    );
  return {
    devices: silent.flatMap(({ name, lastSeenAt }) =>
      lastSeenAt === null ? [] : [{ name, lastSeenAt: lastSeenAt.toISOString() }],
    ),
    held: held?.count ?? 0,
  };
}
