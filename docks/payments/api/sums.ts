import type { TenantSession, Tx } from '@flicker/db';
import { and, between, eq, gte, inArray, lt, sql, type SQL } from 'drizzle-orm';
import type { PgColumn } from 'drizzle-orm/pg-core';
import * as t from '../db/schema';
import type { Method } from '../offline-bodies';

/** Money that moved, added up. A payment counts when it was taken and its reversal when it was made. */

export interface Sums {
  takenPaise: number;
  takenCount: number;
  reversedPaise: number;
  reversedCount: number;
  returnedPaise: number;
}
type Key = { readonly method: Method };

const total = sql<number>`coalesce(sum(${t.payments.amountPaise}), 0)::float8`.mapWith(Number);
const count = sql<number>`count(*)::int`.mapWith(Number);

/** Puts the three kinds of rows with the same key together. */
function join<K extends Key>(
  taken: readonly (K & { paise: number; count: number })[],
  reversed: readonly (K & { paise: number; count: number })[],
  returned: readonly (K & { paise: number; count: number })[],
): (K & Sums)[] {
  const all = new Map<string, K & Sums>();
  const at = (one: K & { paise: number; count: number }) => {
    const same = Object.entries(one).filter(([name]) => name !== 'paise' && name !== 'count');
    const key = Object.fromEntries(same);
    const name = JSON.stringify(same.sort());
    const none = { takenPaise: 0, takenCount: 0, reversedPaise: 0, reversedCount: 0 };
    const row = all.get(name) ?? ({ ...key, ...none, returnedPaise: 0 } as unknown as K & Sums);
    all.set(name, row);
    return row;
  };
  for (const one of taken) Object.assign(at(one), { takenPaise: one.paise, takenCount: one.count });
  for (const one of reversed) {
    Object.assign(at(one), { reversedPaise: one.paise, reversedCount: one.count });
  }
  for (const one of returned) Object.assign(at(one), { returnedPaise: one.paise });
  return [...all.values()];
}

const reversedPayment = and(
  eq(t.payments.tenantId, t.reversals.tenantId),
  eq(t.payments.id, t.reversals.paymentId),
);

/** By person, device and method, from a moment on and before another. */
export async function sumMoves(
  tx: Tx,
  { tenantId }: TenantSession,
  wanted: {
    readonly from: Date;
    readonly to: Date;
    readonly deviceIds: readonly string[] | null;
    readonly staffIds: readonly string[] | null;
  },
) {
  const { from, to, deviceIds, staffIds } = wanted;
  if (deviceIds?.length === 0 || staffIds?.length === 0) return [];
  const where = (
    table: { tenantId: PgColumn; staffId: PgColumn; deviceId: PgColumn },
    at: PgColumn,
  ): SQL | undefined =>
    and(
      eq(table.tenantId, tenantId),
      gte(at, from),
      lt(at, to),
      deviceIds === null ? undefined : inArray(table.deviceId, [...deviceIds]),
      staffIds === null ? undefined : inArray(table.staffId, [...staffIds]),
    );
  const [p, v, r] = [t.payments, t.reversals, t.returns];
  type Row = { staffId: string | null; deviceId: string | null; method: Method };
  type Found = (Row & { paise: number; count: number })[];
  const taken: Found = await tx
    .select({ staffId: p.staffId, deviceId: p.deviceId, method: p.method, paise: total, count })
    .from(p)
    .where(where(p, p.takenAt))
    .groupBy(p.staffId, p.deviceId, p.method);
  const reversed: Found = await tx
    .select({ staffId: v.staffId, deviceId: v.deviceId, method: p.method, paise: total, count })
    .from(v)
    .innerJoin(p, reversedPayment)
    .where(where(v, v.reversedAt))
    .groupBy(v.staffId, v.deviceId, p.method);
  const returned: Found = await tx
    .select({
      ...{ staffId: r.staffId, deviceId: r.deviceId, method: r.method, count },
      paise: sql<number>`sum(${r.amountPaise})::float8`.mapWith(Number),
    })
    .from(r)
    .where(where(r, r.returnedAt))
    .groupBy(r.staffId, r.deviceId, r.method);
  return join(taken, reversed, returned);
}

/** By day in India and method. */
export async function sumDays(
  tx: Tx,
  { tenantId }: TenantSession,
  { fromDay, toDay }: { readonly fromDay: string; readonly toDay: string },
) {
  const [p, v, r] = [t.payments, t.reversals, t.returns];
  const taken = await tx
    .select({ day: p.day, method: p.method, paise: total, count })
    .from(p)
    .where(and(eq(p.tenantId, tenantId), between(p.day, fromDay, toDay)))
    .groupBy(p.day, p.method);
  const reversed = await tx
    .select({ day: v.day, method: p.method, paise: total, count })
    .from(v)
    .innerJoin(p, reversedPayment)
    .where(and(eq(v.tenantId, tenantId), between(v.day, fromDay, toDay)))
    .groupBy(v.day, p.method);
  const returned = await tx
    .select({
      ...{ day: r.day, method: r.method, count },
      paise: sql<number>`sum(${r.amountPaise})::float8`.mapWith(Number),
    })
    .from(r)
    .where(and(eq(r.tenantId, tenantId), between(r.day, fromDay, toDay)))
    .groupBy(r.day, r.method);
  return join(taken, reversed, returned).sort((a, b) => a.day.localeCompare(b.day));
}
